import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareModelProbeProfile, RpcError, RuntimeClient } from '@nano/dsh-integration/client';
import { ModelSetupError } from './model-types.js';

/** Verify candidate credentials and every selected model without changing live Agent routes. */
export async function probeModels(candidate: {provider: string; providers: Record<string, unknown>; models: string[]; api_key?: string}, signal: AbortSignal): Promise<void> {
  let home: string | undefined;
  let client: RuntimeClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  let ready = false;
  let timedOut = false;
  const abort = () => { client?.process.kill('SIGKILL'); };
  const timeout = () => { timedOut = true; abort(); };
  signal.addEventListener('abort', abort, {once: true});
  try {
    signal.throwIfAborted();
    home = await mkdtemp(join(tmpdir(), 'nano-model-probe-'));
    await prepareModelProbeProfile(home);
    signal.throwIfAborted();
    client = new RuntimeClient({home, cwd: home});
    // Boot reads the installed files on this computer. It gets its own budget
    // so a slow disk cannot consume the time reserved for a real model reply.
    timer = setTimeout(timeout, process.platform === 'win32' ? 120_000 : 30_000);
    await Promise.race([client.rpc.request('model.probe.ready', {}), client.exited.then(() => { throw new Error('Verifier exited before initialization'); })]);
    clearTimeout(timer);
    ready = true;
    timer = setTimeout(timeout, 30_000 + candidate.models.length * 45_000);
    await client.rpc.request('model.setup.test', {id: 'probe', ...candidate});
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (ready && timedOut) throw new ModelSetupError('verification_timeout', 'The model verification timed out. Check that the service is reachable from this computer and retry.');
    if (!ready || !(error instanceof RpcError)) {
      throw new ModelSetupError('verifier_unavailable', 'The local model verifier stopped or could not start. Retry or check the runtime on this computer.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    try {
      if (client) { client.process.kill('SIGKILL'); await client.exited.catch(() => {}); }
    } finally {
      if (home) await rm(home, {recursive: true, force: true});
    }
  }
}
