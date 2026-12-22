#!/usr/bin/env node
// A controlled subprocess speaking the portions of all three transports used by a main turn.
import { appendFileSync, closeSync, readFileSync, writeSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const log = data => appendFileSync(join(import.meta.dirname, 'wire'), JSON.stringify(data) + '\n');
// Keep a single stdout writer. A wrapped Windows pipe can outlive closing fd 1.
const send = msg => writeSync(1, JSON.stringify(msg) + '\n');
const sessionId = 'session';
let promptId;
let history = '';
const memory = join(import.meta.dirname, 'memory');
const args = process.argv.slice(2);
const promptFileFlagIdx = args.findIndex(arg => arg === '--append-system-prompt-file' || arg === '--system-prompt-file');
const promptFile = promptFileFlagIdx >= 0 && args[promptFileFlagIdx + 1]
  ? readFileSync(args[promptFileFlagIdx + 1], 'utf8')
  : undefined;
log({ cwd: process.cwd(), args, pid: process.pid, ...(promptFile !== undefined ? { promptFile } : {}) });

createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line);
  log(msg);
  const { id, method, params } = msg;
  const mode = readFileSync(join(import.meta.dirname, 'mode'), 'utf8');
  if (mode === 'probe-instructions' && method === 'initialize') {
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
      try { readFileSync(join(process.env.CODEX_HOME, name)); }
      catch (error) { if (['EPERM','EACCES'].includes(error.code)) continue; throw error; }
      throw new Error('Global instructions are accessible');
    }
  }
  if (mode === 'handshake') return;
  if (method === 'session/cancel' && mode === 'permission') return;
  const answer = result => send({ id, result });
  let text = mode === 'empty' ? '' : 'READY';
  const chunk = (sessionUpdate, value) => send({
    method: 'session/update', params: { sessionId, update: { sessionUpdate, content: { type: 'text', text: value } } },
  });
  if (msg.type === 'control_request') {
    return send({ type: 'control_response', response: { request_id: msg.request_id, subtype: 'success' } });
  }
  if (method === 'config/read') return answer({ config: { mcp_servers: { external: {} } } });
  if (method === 'initialize') return answer({
    protocolVersion: 1,
    agentCapabilities: mode.startsWith('restore') ? { loadSession: true, sessionCapabilities: { resume: {} } } : {},
  });
  if (method === 'session/new' && mode === 'new-no-id') return answer({});
  if ((method === 'session/resume' && mode.startsWith('restore-resume')) ||
      (method === 'session/load' && mode.startsWith('restore-load'))) {
    if (mode.endsWith('-conflict')) return answer({ sessionId: 'other' });
    if (mode.endsWith('-malformed')) return answer(null);
    if (params.sessionId === sessionId) history = readFileSync(memory, 'utf8');
    return answer({});
  }
  if (method === 'session/resume') return send({ id, error: { code: -32601, message: 'Method not found' } });
  if (method === 'session/load') return answer({});
  if (method === 'thread/start' || method === 'thread/resume') return answer({ thread: { id: sessionId } });
  if (method === 'session/new') return answer({ sessionId, modes: { availableModes: [{ id: 'auto' }] } });
  if (method === 'session/set_mode' || method === 'session/set_config_option') return answer({});
  if (method === 'session/cancel') {
    // Refuse to stop and try to complete the abandoned turn during cancellation.
    if (mode === 'late') {
      chunk('agent_message_chunk', 'STALE');
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
    return;
  }
  if (method !== 'turn/start' && method !== 'session/prompt' && msg.type !== 'user') return;
  if (method === 'session/prompt' && mode.startsWith('restore-')) {
    text = 'previous tokens:' + history;
    const token = params.prompt[0].text.match(/token-[123]/)?.[0];
    if (token) appendFileSync(memory, ' ' + token);
  }
  promptId = id;
  if (method === 'turn/start') answer({ turn: { id: 't' } });
  if (mode === 'crash' || mode === 'restore-crash') process.exit(9);
  if (mode === 'reject') return send({ id, error: { code: -32002, message: 'model unavailable' } });
  if (mode === 'disconnect') {
    // Windows pipes have no half-close. Close the writer while stdin keeps the peer alive.
    closeSync(1);
    log({ disconnected: process.pid });
    return;
  }
  if (mode === 'tool') {
    send({ method: 'session/update', params: { sessionId, update: {
      sessionUpdate: 'tool_call', toolCallId: 't', title: 'slow-tool', status: 'in_progress',
    } } });
    const pulse = setInterval(() => {
      if (readFileSync(join(import.meta.dirname, 'mode'), 'utf8') === 'tool') {
        chunk('agent_thought_chunk', 'PRIVATE_THOUGHT');
        return;
      }
      clearInterval(pulse);
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed',
      } } });
      answer({ stopReason: 'end_turn' });
    }, 40);
    return;
  }
  if (mode === 'silent' || mode === 'restore-silent' || mode === 'late') return;
  if (msg.type === 'user') {
    send({ type: 'result', subtype: 'success', result: text });
  } else if (method === 'turn/start') {
    const items = [{ id: 'm', type: 'agentMessage', phase: 'final_answer', text }];
    send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: 't', status: 'completed', items } } });
  } else {
    chunk('agent_thought_chunk', 'PRIVATE_THOUGHT');
    if (mode === 'permission') {
      send({ method: 'session/request_permission', id: 42, params: {
        sessionId, toolCall: { toolCallId: 'a', title: 'bash', rawInput: { command: 'pwd' } },
        options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }],
      } });
      return;
    }
    chunk('agent_message_chunk', text);
    answer({ stopReason: 'end_turn' });
  }
  if (mode === 'idle-exit') setTimeout(() => process.exit(1), 20);
});
