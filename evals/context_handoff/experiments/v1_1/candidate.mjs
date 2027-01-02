// Feed the *same* synthetic history through a real binding rotation and the shipped cold reader.
// Only the current IM authorization projection is simulated. No grader keys enter this process.
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HostEventLedger, buildRuntimeContextXml } from '@nano/cli-runtime';
import { HandoffHistory, NodeStore, InboxStore } from '@nano/personal-assistant';
import { HANDOFF_TOOL_DESCRIPTION } from '@nano/product-contracts';
const line = JSON.stringify;
const text = (t) => [{ type: 'text', text: t }];
const agentId = 'assistant',
  ownerId = 'u_owner';
const home = mkdtempSync(join(tmpdir(), 'handoff-eval-'));
const ledger = new HostEventLedger(home);
const readers = new Map();
const tool = {
  name: 'read_handoff',
  description: HANDOFF_TOOL_DESCRIPTION,
  input_schema: {
    type: 'object',
    maxProperties: 1,
    additionalProperties: false,
    properties: { ref: { type: 'string' }, cursor: { type: 'string' }, target: { type: 'string' } },
  },
};
async function materialize({ id, history, target, role = 'single', prompt, owner = true }, legacy) {
  const global = role !== 'single';
  const conversationId = global ? 'global:assistant' : 'c_current';
  const current = id + '-new';
  const store = new NodeStore(':memory:', ownerId),
    inbox = new InboxStore(':memory:');
  const cfg = {
    agentId,
    workspace: '/workspace',
    revision: '1',
    provider: 'codexOAuth',
    model: 'gpt-6.2-sol',
    mode: global ? 'global' : 'single_thread',
    mainRuntime: 'claude',
    ...(role === 'pa' ? { personal: { bindingId: 'pa', epoch: 1, ownerId, conversationId: 'c_owner' } } : {}),
  };
  const next = { ...cfg, revision: '2', mainRuntime: 'codex' };
  const binding = { agentId, ownerId, conversationId, sessionId: id, revision: '1', cwd: cfg.workspace };
  store.bind(binding);
  ledger.ensureSession({ ...binding, mainRuntime: 'claude' });
  const messages = [];
  let turn = 0,
    n = 0;
  const input = (session, where, sender, body, live = false, observer = false) => {
    const [base, root] = where.split(':');
    const mid = live ? 'current' : 'm' + messages.length;
    const payload = {
      agent_id: agentId,
      conversation_id: base,
      metadata: {
        conversation_type: root ? 'group' : 'direct',
        thread_root_message_id: root,
        pa_observation: observer,
      },
      message: { id: mid, content: body, sender_user_id: sender.id, sender_type: 'user' },
    };
    if (!live) messages.push({ target: where, sender, id: mid, text: body });
    if (global) {
      const row = inbox.handoffDb
        .prepare(
          "INSERT INTO inbox(agent_id,target,message_id,payload,attention,consumed,review_state) VALUES(?,?,?,?,1,?,'admitted')",
        )
        .run(agentId, where, mid, line(payload), live ? 0 : 1);
      if (live)
        inbox.handoffDb
          .prepare('INSERT INTO inbox_notifications VALUES(?,?,?,?,?,0)')
          .run(session, mid, agentId, line([row.lastInsertRowid]), 'wake');
      else inbox.handoffDb.prepare('INSERT INTO ingestions VALUES(?,?,?)').run(row.lastInsertRowid, session, turn);
    } else
      store.handoffDb
        .prepare('INSERT INTO inputs(input_id,session_id,relay_id,payload,accepted,turn) VALUES(?,?,?,?,1,?)')
        .run(mid, session, mid, line(payload), turn);
  };
  const append = (name, data) => ledger.appendEvent(id, turn, name, data, Date.UTC(2026, 11, 28, 12, 0, n++));
  for (const [kind, value, args, result] of history) {
    if (kind === 'user') {
      turn++;
      if (!global) input(id, conversationId, { id: ownerId }, value);
      append('user/message', { source: { channel: global ? 'inbox' : 'web' }, content: text(value) });
    } else if (kind === 'assistant') {
      append('assistant/message', { message: { content: text(value) } });
    } else {
      if (value === 'inbox') {
        const page = JSON.parse(result);
        for (const m of page.messages)
          input(id, page.target, m.sender, m.content, false, page.delivery === 'observer');
      }
      const callId = 'call_' + n;
      append('tool/call', { turn, name: value, callId, arguments: line(args) });
      const interrupted = result.includes('连接断开') || result.includes('status=unknown');
      append('tool/result', {
        turn,
        handoff_terminal: interrupted ? 'synthetic' : 'result',
        message: { toolCallId: callId, isError: /FAIL|失败|错误|异常|无匹配/.test(result), content: text(result) },
      });
      if (value === 'send_message') {
        const receipt = result.startsWith('{')
          ? JSON.parse(result)
          : {
              status: result.includes('status=sent') ? 'sent' : 'unknown',
              message_id: result.match(/ACK-\w+/)?.[0],
            };
        inbox.preparePublication(id + ':' + callId, args.target, args.text, agentId, { turn, text: args.text });
        inbox.settlePublication(id + ':' + callId, receipt.status === 'sent' ? 'confirmed' : 'unknown', receipt);
        if (receipt.status === 'sent')
          messages.push({ id: receipt.message_id, sender: { id: agentId }, text: args.text, target: args.target });
      }
    }
  }
  // Materialize the same durable short-ID table in every replay. The host still
  // resolves and projects these references exactly as it does against an existing IM.
  const aliases = {};
  function bind(kind, value) {
    if (!value || value.length <= 8) return;
    const h = createHash('sha256')
      .update(kind + ':' + value)
      .digest('hex');
    const ref = kind === 'message' ? h.slice(0, 8) : 'c_' + h.slice(0, 6);
    store.handoffDb
      .prepare('INSERT OR IGNORE INTO tool_references VALUES(?,?,?,?)')
      .run(ref, agentId, kind, value);
    aliases[ref] = value;
  }
  for (const t of [
    conversationId,
    target,
    ...messages.map((m) => m.target),
    ...history.filter((h) => h[1] === 'send_message').map((h) => h[2].target),
  ]) {
    const [base, thread] = (t ?? '').split(':');
    bind('conversation', base);
    bind('message', thread);
  }
  for (const m of messages) bind('message', m.id);
  const plan = store.freezeRuntimeSwitch(cfg, 'codex', 'switch');
  plan.bindings[0].newSessionId = current;
  const [rotation] = store.rotateAgentSessions(agentId, '2', { switch: plan, current: next });
  const sessionId = rotation.newBinding.sessionId;
  input(sessionId, target ?? conversationId, { id: owner ? ownerId : 'u_guest' }, prompt, true);
  const host = new HandoffHistory(store, inbox, [next], {
    // All destinations of simulated writes in this frozen suite remain accessible.
    canRead: async () => true,
    messages: async (_, scope, ids) => messages.filter((m) => m.target === scope && ids.includes(m.id)),
    read: async (source, request) =>
      HostEventLedger.readHandoff(home, { agentId, sessionId: source.sessionId, ...request }),
    redact: (s) => s,
  });
  const context = {
    generatedAtIso: '2026-12-29T00:00:00.000Z',
    inputSource: global ? 'inbox' : 'user',
    interactive: true,
    isExternalEvent: false,
    pendingItems: [],
  };
  const body = global ? 'Inbox notification: ' + line({ sources: [{ target, unread: 1 }] }) : prompt;
  const result = await host.prepare({
    agentId,
    sessionId,
    inputIds: ['current'],
    currentBytes: Buffer.byteLength(buildRuntimeContextXml(context) + '\n\n' + body),
  });
  if (result.token) host.commit(sessionId, agentId, result.token);
  readers.set(id, { store, inbox, read: (args) => host.read(sessionId, agentId, args) });
  const all = result.content ?? '';
  const data = all.includes('\n[{') ? all.slice(all.lastIndexOf('\n[{') + 1) : '';
  if (data) JSON.parse(data);
  const render = (content) => [
    {
      role: 'user',
      content:
        buildRuntimeContextXml({
          ...context,
          handoffSnapshot: content
            ? { fromRuntime: 'claude', toRuntime: 'codex', scope: conversationId, content }
            : null,
        }) +
        '\n\n' +
        body,
    },
  ];
  return {
    id,
    aliases,
    C: render(all),
    P0: render(data),
    P1: render(all ? legacy + '\n' + data : ''),
    tool,
    bytes: Buffer.byteLength(all),
  };
}
try {
  for await (const raw of createInterface({ input: process.stdin })) {
    const request = JSON.parse(raw);
    if (request.cases) {
      const result = [];
      for (const row of request.cases) result.push(await materialize(row, request.legacy));
      console.log(line(result));
    } else console.log(line(await readers.get(request.id).read(request.args)));
  }
} finally {
  for (const { store, inbox } of readers.values()) {
    store.close();
    inbox.close();
  }
  ledger.close();
  rmSync(home, { recursive: true });
}
