#!/usr/bin/env node
/**
 * Self-contained ACP v1 stdio test & E2E fixture worker.
 *
 * Behavior is controlled via environment variables or CLI flags:
 *   --banner                 Emit a non-JSON startup banner on stdout before JSON-RPC frames.
 *   --session-delay-ms=N     Delay session/new to exercise slow startup probes.
 *   --no-models              Report an empty models list from session/new.
 *   --no-resume              Omit loadSession/resumeSession capabilities and reject session/resume.
 *   --auth-error             Reject session/new with an authentication-required error.
 *   --modes=a,b              Report availableModes (default: none unless set).
 *   --modes-json=JSON        Report rich availableModes objects [{id,name?,description?}].
 *   --default-mode=ID        Set currentModeId reported in session/new.
 *   --require-permission     Send a session/request_permission before replying.
 *   --hosted-mcp-tool=NAME   Send a session/request_permission for a hosted MCP tool name.
 *   --echo-env=KEY           Echo process.env[KEY] inside the reply/error to verify redaction.
 *   --fail-with-env=KEY      Fail session/new with process.env[KEY] in stderr/error.
 */
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const flagValue = (prefix) => {
  const hit = argv.find((arg) => arg.startsWith(`${prefix}=`));
  return hit ? hit.slice(prefix.length + 1) : undefined;
};

if (hasFlag('--banner') || process.env.FAKE_ACP_BANNER === '1') {
  process.stdout.write('Fake ACP v1 Worker v1.0 starting up...\n');
}

const noModels = hasFlag('--no-models') || process.env.FAKE_ACP_NO_MODELS === '1';
const noResume = hasFlag('--no-resume') || process.env.FAKE_ACP_NO_RESUME === '1';
const authError = hasFlag('--auth-error') || process.env.FAKE_ACP_AUTH_ERROR === '1';
const modesJsonRaw = flagValue('--modes-json') ?? process.env.FAKE_ACP_MODES_JSON;
const modesRaw = flagValue('--modes') ?? process.env.FAKE_ACP_MODES;
const richModes = (() => {
  if (modesJsonRaw) {
    try {
      const parsed = JSON.parse(modesJsonRaw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim())
          .map((item) => ({
            id: item.id.trim(),
            ...(typeof item.name === 'string' && item.name.trim() ? { name: item.name.trim() } : { name: item.id.trim() }),
            ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
          }));
      }
    } catch {
      // Ignore malformed JSON in fixture flag.
    }
  }
  if (modesRaw) {
    return modesRaw.split(',').map((s) => s.trim()).filter(Boolean).map((m) => ({ id: m, name: m }));
  }
  return [];
})();
const availableModes = richModes.map((m) => m.id);
const defaultModeFlag = flagValue('--default-mode') ?? process.env.FAKE_ACP_DEFAULT_MODE;
const requirePermission = hasFlag('--require-permission') || process.env.FAKE_ACP_REQUIRE_PERMISSION === '1';
const hostedMcpTool = flagValue('--hosted-mcp-tool') ?? process.env.FAKE_ACP_HOSTED_MCP_TOOL;
const echoEnvKey = flagValue('--echo-env') ?? process.env.FAKE_ACP_ECHO_ENV;
const failWithEnvKey = flagValue('--fail-with-env') ?? process.env.FAKE_ACP_FAIL_WITH_ENV;

let sessionSeq = 0;
let currentMode = (defaultModeFlag && defaultModeFlag.trim()) || availableModes[0] || 'default';
let currentModel = noModels ? null : 'fake-acp-pro';
let rpcSeq = 1000;
const pendingClientRequests = new Map();

function send(frame) {
  process.stdout.write(JSON.stringify(frame) + '\n');
}

function requestClient(method, params) {
  const id = rpcSeq++;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

function extractPromptText(prompt) {
  if (!Array.isArray(prompt)) return '';
  return prompt
    .map((block) => (block && typeof block === 'object' && typeof block.text === 'string' ? block.text : ''))
    .join('\n')
    .trim();
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Handle response from host for our client-bound requests (e.g. session/request_permission).
  if (typeof msg.id === 'number' && !msg.method && pendingClientRequests.has(msg.id)) {
    const waiter = pendingClientRequests.get(msg.id);
    pendingClientRequests.delete(msg.id);
    if (msg.error) waiter.reject(new Error(String(msg.error.message ?? 'Client error')));
    else waiter.resolve(msg.result ?? {});
    return;
  }

  const { id, method, params } = msg;
  if (!method) return;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'fake-acp-v1', version: '1.0.0' },
        agentCapabilities: {
          loadSession: !noResume,
          sessionCapabilities: noResume ? {} : { resume: {} },
        },
        ...(authError ? { authMethods: [{ id: 'cli_login', name: 'CLI Login' }] } : {}),
      },
    });
    return;
  }

  if (method === 'session/new') {
    const delayMs = Number(flagValue('--session-delay-ms') || 0);
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    if (failWithEnvKey) {
      const leaked = process.env[failWithEnvKey] ?? '';
      process.stderr.write(`Fatal init error with secret=${leaked}\n`);
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32001, message: `Handshake failed secret=${leaked}` },
      });
      return;
    }
    if (authError) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: 'Authentication required: please run fake-acp login in terminal' },
      });
      return;
    }
    const sessionId = `fake-acp-sess-${++sessionSeq}`;
    const configOptions = [];
    if (!noModels) {
      configOptions.push({
        id: 'model',
        category: 'model',
        name: 'Model',
        currentValue: currentModel,
        options: [
          { value: 'fake-acp-pro', name: 'Fake ACP Pro' },
          { value: 'fake-acp-fast', name: 'Fake ACP Fast' },
        ],
      });
    }
    const result = {
      sessionId,
      ...(configOptions.length > 0 ? { configOptions } : {}),
      ...(richModes.length > 0
        ? {
            modes: {
              currentModeId: currentMode,
              availableModes: richModes,
            },
          }
        : {}),
    };
    send({ jsonrpc: '2.0', id, result });
    return;
  }

  if (method === 'session/resume') {
    if (noResume) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Method not found: session/resume' },
      });
      return;
    }
    const sessionId = params?.sessionId || `fake-acp-resumed-${++sessionSeq}`;
    send({ jsonrpc: '2.0', id, result: { sessionId, resumed: true } });
    return;
  }

  if (method === 'session/set_mode') {
    const requested = params?.modeId;
    if (availableModes.length > 0 && !availableModes.includes(requested)) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unsupported mode: ${requested}` },
      });
      return;
    }
    currentMode = requested;
    send({ jsonrpc: '2.0', id, result: { modeId: currentMode } });
    return;
  }

  if (method === 'session/set_config_option') {
    if (params?.configId === 'model' && typeof params?.value === 'string') {
      currentModel = params.value;
    }
    send({ jsonrpc: '2.0', id, result: { ok: true } });
    return;
  }

  if (method === 'session/cancel') {
    if (id !== undefined) send({ jsonrpc: '2.0', id, result: { cancelled: true } });
    return;
  }

  if (method === 'session/prompt') {
    const sessionId = params?.sessionId ?? 'unknown';
    const promptText = extractPromptText(params?.prompt);
    const notes = [];

    if (hostedMcpTool) {
      const toolCallId = 'tc-hosted-1';
      const rawInput = hostedMcpTool === 'invoke_subagent' ? { file_path: 'README.md', prompt: 'Review the introduction' } : { message: 'progress ping' };
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: hostedMcpTool,
            rawInput,
          },
        },
      });
      const perm = await requestClient('session/request_permission', {
        sessionId,
        toolCall: { toolCallId, title: hostedMcpTool, rawInput },
        options: [
          { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' },
        ],
      });
      notes.push(`hosted_perm=${perm?.outcome?.optionId ?? perm?.outcome?.outcome ?? 'unknown'}`);
    }

    if (requirePermission || /\[REQUIRE_PERM\]/i.test(promptText)) {
      const toolCallId = 'tc-bash-1';
      const cmdSecret = echoEnvKey && process.env[echoEnvKey] ? ` --token=${process.env[echoEnvKey]}` : '';
      const command = `rm -rf /tmp/nano-demo-check${cmdSecret}`;
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: 'bash',
            kind: 'execute',
            rawInput: { command },
          },
        },
      });
      const perm = await requestClient('session/request_permission', {
        sessionId,
        toolCall: {
          toolCallId,
          title: 'bash',
          kind: 'execute',
          rawInput: { command },
        },
        options: [
          { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' },
        ],
      });
      notes.push(`perm=${perm?.outcome?.optionId ?? perm?.outcome?.outcome ?? 'unknown'}`);
    }

    const secretSuffix = echoEnvKey && process.env[echoEnvKey] ? ` secret=${process.env[echoEnvKey]}` : '';
    const reply = `ACP_OK session=${sessionId} mode=${currentMode} model=${currentModel ?? 'default'}${notes.length ? ` ${notes.join(' ')}` : ''}${secretSuffix}`;

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: reply },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn' },
    });
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } });
  }
});
