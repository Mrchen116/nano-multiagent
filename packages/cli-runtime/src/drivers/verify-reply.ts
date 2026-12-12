import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretRedactionCore } from '../credentials/redaction-core.js';
import { nativeCliEnvironment } from './cli-environment.js';
import { openCliWorker, type CliWorkerOptions } from './drivers.js';

function unsupportedProbe(): Error {
  return Object.assign(new Error('CLI does not support isolated verification'), { code: 'unsupported' });
}

/**
 * Request one real assistant reply without opening a Nano session or registering host tools.
 *
 * Args:
 *   options: Candidate CLI, model and node-local launch settings.
 *   signal: User cancellation and overall probe deadline, including startup.
 * Raises:
 *   Error: The CLI failed, produced no assistant text or could not be safely probed.
 */
export async function verifyCliReply(
  options: Pick<CliWorkerOptions, 'runtime' | 'acpLaunch' | 'model' | 'reasoningEffort' | 'runtimeEnv' | 'executableOverride'>,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const { runtime, model, reasoningEffort, acpLaunch, executableOverride, runtimeEnv } = options;
  if (runtime === 'codex') {
    // Even ephemeral threads with project_doc_max_bytes=0 implicitly include these global instructions.
    // Moving CODEX_HOME would switch the credential store and no longer verify the actual account.
    const env = { ...nativeCliEnvironment(), ...runtimeEnv };
    const home = env.CODEX_HOME || join(env.HOME || homedir(), '.codex');
    if (['AGENTS.md', 'AGENTS.override.md'].some(name => existsSync(join(home, name)))) throw unsupportedProbe();
  }
  const redaction = new SecretRedactionCore();
  redaction.registerValues(Object.values(options.acpLaunch?.env ?? {}));
  const cwd = await mkdtemp(join(tmpdir(), 'nano-cli-verify-'));
  const result = Promise.withResolvers<{ success: boolean; text: string }>();
  let driver: Awaited<ReturnType<typeof openCliWorker>> | undefined;
  try {
    driver = await openCliWorker({
      runtime, model, reasoningEffort, acpLaunch, executableOverride, runtimeEnv, cwd, signal, verification: true,
      instructions: 'Reply only with READY. Do not use tools, access files or perform any other action.',
      redact: value => redaction.redactText(value),
      onReport: async () => {},
      onDetail: async () => {},
      onEnd: async (_, state, text) => result.resolve({ success: state === 'completed', text }),
    });
    await driver.send('Reply with READY.');
    const { success, text } = await result.promise;
    signal.throwIfAborted();
    if (!success) throw new Error(text || 'CLI reply failed');
    if (!text.trim()) throw new Error('Empty assistant reply');
  } catch (error) {
    signal.throwIfAborted();
    const message = redaction.redactText(error instanceof Error ? error.message : String(error));
    // A missing safety flag on an older built-in CLI is distinct from a model or transport failure.
    const unavailableFlag = /unknown (?:option|flag).*--(?:safe-mode|strict-mcp-config|disable-slash-commands|no-session-persistence|tools|sandbox|include-default-customizations)\b/i;
    if (!driver && runtime === 'codex' && (error as { code?: unknown }).code === 'unsupported') throw unsupportedProbe();
    if (!driver && (runtime === 'claude' || runtime === 'antigravity') && unavailableFlag.test(message)) {
      throw unsupportedProbe();
    }
    throw new Error(message);
  } finally {
    try {
      await driver?.close();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
