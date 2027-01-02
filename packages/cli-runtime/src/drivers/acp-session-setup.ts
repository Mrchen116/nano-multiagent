import { CliAckTimeoutError } from './cli-process.js';
import type { CliWorkerOptions, TurnEvents } from './drivers.js';
import type { HostedMcpServerSpec } from './worker-permissions.js';
import {
  ACP_SESSION_NEW_TIMEOUT_MS,
  AcpSessionNewTimeoutError,
  acpModelChange,
  assertAcpModeSupported,
  buildAcpMcpServers,
  extractAcpConfigOptions,
  type AcpSessionSetup,
} from './acp-driver-helpers.js';

export interface AcpHandshakeParams {
  options: CliWorkerOptions;
  hosted: readonly HostedMcpServerSpec[];
  displayName: string;
  isAntigravity: boolean;
  mode?: string | null;
  events: TurnEvents;
  sessionNewTimeoutMs?: number;
  request: <T>(method: string, reqParams: unknown, timeoutMs?: number) => Promise<T>;
}

export interface AcpHandshakeResult {
  sessionId: string;
  supportsAppend: boolean;
  model: string | undefined;
}

/**
 * Perform the ACP v1 `initialize` + session create/restore + mode/model setup handshake.
 *
 * Args:
 *   params: Driver configuration, hosted MCP servers, and bound JSON-RPC requester.
 * Returns:
 *   Resolved session identity, system-prompt append capability, and initial model ID.
 * Raises:
 *   AcpSessionNewTimeoutError: When `session/new` exceeds its acknowledgment timeout while not aborted.
 *   AntigravityDegradedStartupError: When Antigravity omits its required permission mode.
 */
export async function initializeAcpSession(params: AcpHandshakeParams): Promise<AcpHandshakeResult> {
  const { options, hosted, displayName, isAntigravity, mode, events, request } = params;
  const initialized = await request<{
    agentCapabilities?: {
      loadSession?: boolean;
      sessionCapabilities?: { resume?: unknown };
      _meta?: { antigravity?: { systemPrompt?: { append?: boolean } } };
    };
  }>('initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'nano_worker', title: 'Crewden worker', version: '1' },
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
  });
  const supportsAppend =
    isAntigravity && initialized?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
  const mcpServers = buildAcpMcpServers(hosted);
  const meta = supportsAppend
    ? { _meta: { antigravity: { systemPrompt: { append: options.instructions } } } }
    : {};

  let setup: AcpSessionSetup;
  if (options.sessionId) {
    const restore = { sessionId: options.sessionId, cwd: options.cwd, mcpServers, ...meta };
    const capabilities = initialized?.agentCapabilities;
    const methods = [
      ...(capabilities?.sessionCapabilities?.resume ? ['session/resume'] : []),
      ...(capabilities?.loadSession ? ['session/load'] : []),
    ];
    let restored: AcpSessionSetup | undefined;
    for (const method of methods) {
      try {
        const loaded = await request<AcpSessionSetup>(method, restore);
        if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
          throw new Error(`${displayName} returned a malformed ${method} response`);
        }
        // ACP restore responses omit the ID. Keep any explicit echo for the identity check below.
        restored = { sessionId: options.sessionId, ...loaded };
        break;
      } catch (error) {
        // Only a missing method permits a second protocol choice. Auth, network and model failures stand.
        if ((error as { code?: unknown }).code !== -32601) throw error;
      }
    }
    if (!restored) throw new Error(`${displayName} does not support session/resume or session/load`);
    setup = restored;
  } else {
    const configuredTimeout = params.sessionNewTimeoutMs ?? options.sessionNewTimeoutMs;
    const sessionNewTimeoutMs =
      typeof configuredTimeout === 'number' && Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? configuredTimeout
        : ACP_SESSION_NEW_TIMEOUT_MS;
    try {
      setup = await request<AcpSessionSetup>(
        'session/new',
        { cwd: options.cwd, mcpServers, ...meta },
        sessionNewTimeoutMs,
      );
    } catch (error) {
      if (!options.signal?.aborted && error instanceof CliAckTimeoutError) {
        throw new AcpSessionNewTimeoutError(error);
      }
      throw error;
    }
    if (!setup?.sessionId) throw new Error(`${displayName} returned an empty session id`);
  }

  if (!setup?.sessionId || (options.sessionId && setup.sessionId !== options.sessionId)) {
    throw new Error(`${displayName} returned a different or empty session id`);
  }
  const sessionId = setup.sessionId;
  if (mode) {
    assertAcpModeSupported(setup, mode, isAntigravity, displayName);
    await request('session/set_mode', { sessionId, modeId: mode });
  }
  const config = extractAcpConfigOptions(setup);
  const { effortConfigOption, selectedModel, observedModels } = config;
  const current = typeof selectedModel === 'string' && selectedModel ? selectedModel : undefined;
  if (observedModels.length > 0) options.onModelsObserved?.(observedModels, current ?? null);
  const change = acpModelChange(config, options.model);
  if (change) await request('session/set_config_option', { sessionId, ...change });
  const model = change?.value ?? current;
  if (model) events.details.model = model;
  if (options.reasoningEffort && (change || options.reasoningEffort !== effortConfigOption?.currentValue)) {
    const configId =
      typeof effortConfigOption?.id === 'string' && effortConfigOption.id
        ? effortConfigOption.id
        : 'thought_level';
    await request('session/set_config_option', { sessionId, configId, value: options.reasoningEffort });
  }
  return { sessionId, supportsAppend, model };
}
