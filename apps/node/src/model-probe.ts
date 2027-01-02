import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { terminateRuntimeTree } from '@nano/cli-runtime';
import type { BuiltinModelCatalogEntry } from '@nano/product-contracts/builtin-model-catalog';
import { prepareModelProbeProfile, RpcError, RuntimeClient, type RpcDiagnosticData } from '@nano/dsh-integration/client';
import { ModelSetupError, type ModelSetupErrorCode } from './model-types.js';

export interface ProbeResult {
  resolved_models?: { id: string; reasoning?: { default?: string; levels: string[] } }[];
  deepseek_models?: BuiltinModelCatalogEntry['models'];
}

const KNOWN_DIAGNOSTIC_CODES = new Set<ModelSetupErrorCode>([
  'anthropic_base_url_v1',
  'access_denied',
  'auth_failed',
  'endpoint_not_found',
  'model_not_found',
  'quota_or_rate_limited',
  'invalid_request',
  'upstream_server_error',
  'network_unreachable',
  'verification_timeout',
  'empty_response',
  'discovery_unsupported',
  'connection_failed',
]);

/** Translate a redacted diagnostic code and scalar metadata into a safe user-facing error. */
export function diagnosticToSetupError(data?: RpcDiagnosticData): ModelSetupError {
  const code: ModelSetupErrorCode = data && KNOWN_DIAGNOSTIC_CODES.has(data.diagnostic_code as ModelSetupErrorCode)
    ? (data.diagnostic_code as ModelSetupErrorCode)
    : 'connection_failed';
  const statusSuffix = data?.http_status ? ` (HTTP ${data.http_status})` : '';
  const modelLabel = data?.failed_model ? ` "${data.failed_model}"` : '';
  let message: string;
  switch (code) {
    case 'anthropic_base_url_v1':
      message = `Anthropic Messages appends /v1/messages automatically${statusSuffix}. Remove the trailing /v1 from the API URL and retry.`;
      break;
    case 'access_denied':
      message = `The service denied access${statusSuffix}. Check model permissions and service access policies.`;
      break;
    case 'auth_failed':
      message = `Authentication failed${statusSuffix}. Check the API key and permissions, then retry.`;
      break;
    case 'endpoint_not_found':
      message = `The API endpoint path was not found${statusSuffix}. Check the API URL and protocol, then retry.`;
      break;
    case 'model_not_found':
      message = `Model${modelLabel} was not found or is not accessible on this service${statusSuffix}. Check the model ID and retry.`;
      break;
    case 'quota_or_rate_limited':
      message = `The model service rate-limited or rejected this request due to quota${statusSuffix}. Check your quota or retry shortly.`;
      break;
    case 'invalid_request':
      message = `The model service rejected the test request${statusSuffix}. Check the protocol, model ID, and reasoning levels, then retry.`;
      break;
    case 'upstream_server_error':
      message = `The upstream model service returned a server error${statusSuffix}. Retry shortly.`;
      break;
    case 'network_unreachable':
      message = 'Could not reach the model service from this computer. Check the URL, network, or proxy settings and retry.';
      break;
    case 'verification_timeout':
      message = `The model verification timed out${statusSuffix}. Check that the service is reachable from this computer and retry.`;
      break;
    case 'empty_response':
      message = `Model${modelLabel} returned no text response during verification. Check that the model supports text replies.`;
      break;
    case 'discovery_unsupported':
      message = 'This protocol does not support automatic model listing. Add model IDs manually.';
      break;
    default:
      message = `Connection could not be verified${statusSuffix}. Check the service, models and credentials, then retry.`;
      break;
  }
  if (modelLabel && code !== 'model_not_found' && code !== 'empty_response') message = `Model${modelLabel}: ${message}`;
  return new ModelSetupError(code, message, undefined, {
    ...(data?.http_status !== undefined ? { http_status: data.http_status } : {}),
    ...(data?.failed_model ? { failed_model: data.failed_model } : {}),
  });
}

/** Verify candidate credentials and every selected model without changing live Agent routes. */
export async function probeModels(
  candidate: { provider: string; providers: Record<string, unknown>; models: string[]; reasoning_efforts?: Record<string,string>; api_key?: string },
  signal: AbortSignal,
): Promise<ProbeResult> {
  let home: string | undefined;
  let client: RuntimeClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  type Phase = 'startup' | 'preparation' | 'testing';
  let phase: Phase = 'startup';
  let expiredPhase: Phase | undefined;
  let currentModel: string | undefined;
  let treeKill: Promise<void> | undefined;
  const terminateClient = () => {
    const proc = client?.process;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
    if (proc.pid) {
      treeKill ??= terminateRuntimeTree(proc.pid).catch(() => { proc.kill('SIGKILL'); });
    } else {
      proc.kill('SIGKILL');
    }
  };
  const abort = () => { terminateClient(); };
  const armDeadline = (nextPhase: Phase, ms: number) => {
    clearTimeout(timer);
    phase = nextPhase;
    timer = setTimeout(() => { expiredPhase = nextPhase; abort(); }, ms);
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    home = await mkdtemp(join(tmpdir(), 'nano-model-probe-'));
    await prepareModelProbeProfile(home);
    signal.throwIfAborted();
    client = new RuntimeClient({ home, cwd: home });
    // Boot reads the installed files on this computer. It gets its own budget
    // so a slow disk cannot consume the time reserved for a real model reply.
    const localDeadlineMs = process.platform === 'win32' ? 120_000 : 30_000;
    armDeadline('startup', localDeadlineMs);
    await Promise.race([client.rpc.request('model.probe.ready', {}), client.exited.then(() => { throw new Error('Verifier exited before initialization'); })]);
    if (expiredPhase) throw new Error(`Model probe deadline expired during ${expiredPhase}`);
    armDeadline('preparation', localDeadlineMs);
    client.rpc.onNotification((method, notice) => {
      if (expiredPhase || method !== 'model.setup.notice' || notice.id !== 'probe' || notice.state !== 'testing') return;
      currentModel = notice.model;
      // Later models update the timeout diagnostic without resetting the shared deadline.
      if (phase === 'preparation') armDeadline('testing', 30_000 + candidate.models.length * 45_000);
    });
    const result = await client.rpc.request('model.setup.test', { id: 'probe', ...candidate }) as ProbeResult | undefined;
    signal.throwIfAborted();
    if (expiredPhase) throw new Error(`Model probe deadline expired during ${expiredPhase}`);
    return result ?? {};
  } catch (error) {
    signal.throwIfAborted();
    if (expiredPhase === 'preparation') throw new ModelSetupError('verifier_prepare_timeout', 'This computer timed out preparing the model service. Check the local runtime and retry.');
    if (expiredPhase === 'testing') throw diagnosticToSetupError({ diagnostic_code: 'verification_timeout', failed_model: currentModel });
    if (expiredPhase === 'startup' || phase === 'startup' || !(error instanceof RpcError)) {
      throw new ModelSetupError('verifier_unavailable', 'The local model verifier stopped or could not start. Retry or check the runtime on this computer.');
    }
    if (error.data) throw diagnosticToSetupError(error.data);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    try {
      if (client) {
        terminateClient();
        await treeKill;
        await client.exited.catch(() => {});
      }
    } finally {
      if (home) await rm(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
    }
  }
}
