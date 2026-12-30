// Build @nano/product-contracts and @nano/im-server first. Run with Node 24+.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';

// node capacity.mjs [users streams seconds hz sendsPerSecond] [mixed|pure|agent|history]
// Pure includes browser session recovery from one unlisted source in batches of up to 32.
const mode = process.argv[7] ?? 'mixed';
assert(['mixed', 'pure', 'agent', 'history'].includes(mode));
const [users, configuredStreams, seconds, hz, rate] = [1000, 100, 60, 5, 50].map((d, i) => Number(process.argv[i + 2] ?? d));
const streams = mode === 'pure' ? 0 : configuredStreams;
// 100 additional joined conversations per user (50,000 distinct DMs at 1,000 users).
const history = mode === 'history' ? users * 50 : 0;
for (const n of [users, configuredStreams, seconds, hz, rate]) assert(Number.isSafeInteger(n) && n > 0);
assert(users >= 3 && users <= 2000 && streams <= users && hz <= 30 && seconds <= 600 && rate <= 500);
const dir = mkdtempSync(join(tmpdir(), 'nano-capacity-'));
const child = fork(new URL('./capacity-server.mjs', import.meta.url), [dir, users, streams, mode, history], {
  env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('IM_'))),
    WEB_CONCURRENCY: '1',
  },
});
const exit = once(child, 'exit');
const sockets = new Set();
const failures = [];
const fail = (error) => {
  if (failures.length < 10) failures.push(String(error) + ' ' + String(error?.cause ?? ''));
};
const clock = () => performance.now();
const report = (samples) => {
  samples.sort((a, b) => a - b);
  const q = (p) => Math.round(samples[Math.ceil(samples.length * p) - 1] ?? NaN);
  return { n: samples.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
};
async function limited(n, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(32, n) }, async () => {
      while (next < n) await fn(next++);
    }),
  );
}
function timeout(promise, ms, reason) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(reason)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
async function inspect(command) {
  const reply = once(child, 'message');
  child.send(command);
  return (await timeout(reply, 15000, 'server inspection timeout'))[0];
}
async function run({ url, tokens, runtime, cookies }) {
  const wsUrl = url.replace('http:', 'ws:');
  const sendMs = [],
    deliveryMs = [],
    listMs = [],
    deltaMs = [],
    ackMs = [],
    receiptMs = [];
  const recoveryRelay = Promise.withResolvers();
  const groupDeliveries = new Map();
  let groupHints = 0;
  const work = new Set(),
    sentIds = new Map(),
    delivered = new Map(),
    open = [],
    clients = [];
  const expected = new Map(),
    seq = Array(streams).fill(0);
  let measuring = false,
    request = 0,
    start = 0;
  function track(promise) {
    work.add(promise);
    promise.catch(fail).finally(() => work.delete(promise));
  }
  // Keep socket counts bounded under overload. Time spent waiting for a slot
  // is included in the open-loop latency samples.
  const waiters = [];
  let available = 32;
  async function http(...args) {
    if (available) available--;
    else await new Promise((resolve) => waiters.push(resolve));
    try {
      return await requestJson(...args);
    } finally {
      if (waiters.length) waiters.shift()();
      else available++;
    }
  }
  async function requestJson(i, path, body, key) {
    const res = await fetch(url + '/im/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + tokens[i],
        ...(key && { 'Idempotency-Key': key }),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error(path + ' ' + res.status + ' ' + (await res.text()).slice(0, 150));
    return res.json();
  }
  function socket(path, options) {
    const ws = new WebSocket(wsUrl + path, { ...options, handshakeTimeout: 15000 });
    sockets.add(ws);
    ws.on('error', fail);
    ws.on('close', (code) => {
      sockets.delete(ws);
      if (measuring || code === 1013) fail('unexpected close ' + code);
    });
    return ws;
  }
  async function node(i) {
    const id = 'node' + i,
      agent = 'bot' + i;
    const ws = socket('/im/ws/gateway', { headers: { authorization: 'Bearer ' + runtime[i] } });
    const waiting = new Map();
    ws.on('message', (raw) => {
      const { type, payload } = JSON.parse(raw);
      if (type === 'relay.message') {
        track(receiveRelay(payload));
        return;
      }
      const entry = waiting.get(payload?.request_id);
      if (!entry) return;
      waiting.delete(payload.request_id);
      if (type !== 'ack') entry.reject(Error('node ' + type + ' ' + payload.code));
      else entry.resolve(payload);
    });
    await once(ws, 'open');
    function send(payload, type = 'node.streaming_delta') {
      const key = String(++request);
      return timeout(
        new Promise((resolve, reject) => {
          waiting.set(key, { resolve, reject });
          ws.send(JSON.stringify({ type, payload: { node_id: id, ...payload, request_id: key } }));
        }),
        15000,
        'missing node ACK ' + key,
      );
    }
    async function receiveRelay({ message, agent_id, conversation_id, relay_task_id }) {
      assert.equal(mode, 'agent');
      assert.equal(agent_id, agent);
      if (message.content === 'check resume') {
        assert.equal(conversation_id, 'stream0');
        recoveryRelay.resolve({ message, relay_task_id });
        return;
      }
      const j = Number(message.content.slice(4));
      const sender = j % users;
      assert.equal(i, sender % streams);
      assert.equal(conversation_id, agentChat(sender));
      assert.equal(message.sender_user_id, 'u' + sender);
      recordDelivery(j, message.content, message.id);
      const t = clock();
      // SingleThread direct messages use relay completion, not a per-recipient read receipt.
      const receipt = await send({ relay_task_id, delivery_status: 'completed' }, 'node.delivery_receipt');
      assert.equal(receipt.relay_task_id, relay_task_id);
      receiptMs.push(clock() - t);
    }
    await send({ agents: [agent], agent_work_modes: { [agent]: 'single_thread' } }, 'node.register');
    open[i] = send;
  }
  function agentChat(i) {
    return (i < streams ? 'stream' : 'inbox') + i;
  }
  function recordDelivery(j, content, id) {
    assert.equal(content, 'msg-' + j);
    assert(Number.isInteger(j) && j >= 0 && j < rate * seconds);
    assert(!delivered.has(j), 'duplicate delivery ' + j);
    assert(id);
    delivered.set(j, id);
    deliveryMs.push(clock() - dueSend(j));
  }
  function receive(i, frame) {
    const { event_type: type, data } = frame;
    if (frame.conversation_id === 'group') {
      if (type === 'message.created') {
        assert.equal(data.content, 'burst');
        assert(!groupDeliveries.has(i), 'duplicate group delivery');
        groupDeliveries.set(i, data.message_id);
      }
      if (type === 'message.receipts_changed') {
        assert.equal(i, 0, 'live group hint sent to non-author');
        groupHints++;
      }
      return;
    }
    if (type === 'message.delta') {
      const entry = expected.get(data.message_id);
      assert.equal(entry?.user, i, 'wrong stream audience');
      const j = seq[i]++;
      assert.equal(data.offset, j * 8);
      assert.equal(data.delta_text, chunk(j));
      deltaMs.push(clock() - dueDelta(i, j));
    }
    if (type !== 'message.created' || data.sender_type !== 'user' || data.sender_user_id === 'u' + i) return;
    const j = Number(data.content.slice(4));
    assert.notEqual(mode, 'agent');
    assert.equal(data.sender_user_id, 'u' + (j % users));
    assert.equal(i, (j + 1) % users);
    recordDelivery(j, data.content, data.message_id);
    const t = clock();
    track(http(i, 'message-receipts', { message_ids: [data.message_id] }).then(() => receiptMs.push(clock() - t)));
  }
  async function connect(i, after = 0, onFrame = (frame) => receive(i, frame)) {
    const { ticket } = await http(i, 'auth/ws-ticket', {});
    const ws = socket('/im/ws/user?ticket=' + encodeURIComponent(ticket), { origin: 'http://127.0.0.1' });
    clients[i] = ws;
    await timeout(
      new Promise((resolve, reject) => {
        ws.on('message', (raw) => {
          const frame = JSON.parse(raw);
          if (frame.event_type === 'stream.ready') {
            ws.send(JSON.stringify({ op: 'resume', after_event_id: after }));
            ws.send(JSON.stringify({ op: 'ping' }));
          } else if (frame.op === 'pong') resolve();
          else {
            try {
              onFrame(frame);
            } catch (e) {
              fail(e);
            }
          }
        });
        ws.once('error', reject);
      }),
      20000,
      'resume timeout ' + i,
    );
  }
  const chunk = (j) => String(j).padStart(8, '0');
  const dueSend = (j) => start + (1000 * j) / rate;
  const dueDelta = (i, j) => start + (1000 * (j + i / streams)) / hz;
  const begin = clock();
  await limited(streams, node);
  await limited(users, async (i) => {
    if (mode === 'pure') {
      const response = await fetch(url + '/im/v1/auth/refresh', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1',
          'X-IM-Session': 'browser',
          cookie: 'im_refresh=' + cookies[i],
          'content-type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(response.status, 200, 'browser refresh ' + response.status);
      const session = await response.json();
      assert.equal(session.user.id, 'u' + i);
      tokens[i] = session.access_token;
    }
    await connect(i);
  });
  const resumed = clock();
  const messages = [];
  await limited(streams, async (i) => {
    const { message_id } = await open[i]({
      kind: 'turn_start',
      agent_id: 'bot' + i,
      conversation_id: 'stream' + i,
      lifecycle_revision: 1,
    });
    messages[i] = message_id;
    expected.set(message_id, { user: i });
  });
  const { ready } = await inspect('start');
  assert.equal(ready, users);
  const setupMs = Math.round(resumed - begin);
  console.log(JSON.stringify({ mode, history, users, streams, seconds, hz, rate, ready, setupMs }));
  measuring = true;
  const keepAlive = setInterval(() => {
    for (const ws of clients) ws.send(JSON.stringify({ op: 'ping' }));
  }, 30000);
  try {
    start = clock();
    let m = 0,
      d = 0,
      l = 0;
    // Open loop. Count backlog from scheduled time, including late dispatch by the driver.
    while (m < seconds * rate || d < seconds * hz * streams || l < seconds * 2) {
      if (failures.length || work.size > 3000)
        throw Error(
          'overload or rejected traffic at ' + m + ' sends, ' + work.size + ' pending: ' + failures.join(','),
        );
      const t = clock();
      while (m < seconds * rate && dueSend(m) <= t) {
        const j = m++,
          i = j % users;
        track(
          http(
            i,
            'conversations/' + (mode === 'agent' ? agentChat(i) : 'dm' + i) + '/messages',
            { sender: { type: 'user', id: 'u' + i }, content: 'msg-' + j, attachments: [], timezone: 'Asia/Shanghai' },
            'client-' + j,
          ).then((msg) => {
            assert.equal(msg.content, 'msg-' + j);
            sentIds.set(j, msg.id);
            sendMs.push(clock() - dueSend(j));
          }),
        );
      }
      while (d < seconds * streams * hz && start + (1000 * d) / (streams * hz) <= t) {
        const i = d % streams,
          j = Math.floor(d++ / streams);
        track(
          open[i]({
            kind: 'message_delta',
            message_id: messages[i],
            delta_text: chunk(j),
            idempotency_key: 'd' + j,
            lifecycle_revision: 1,
          }).then(() => ackMs.push(clock() - dueDelta(i, j))),
        );
      }
      while (l < seconds * 2 && start + 500 * l <= t) {
        const j = l++,
          i = j % users;
        track(
          http(i, 'conversations').then((list) => {
            assert(list.items.some((c) => c.id === 'dm' + i));
            if (history) assert.equal(list.items.filter((c) => c.id.startsWith('past')).length, 100);
            listMs.push(clock() - (start + 500 * j));
          }),
        );
      }
      await sleep(1);
    }
    const deadline = clock() + 20000;
    while ((work.size || delivered.size < m || deltaMs.length < d) && clock() < deadline && !failures.length)
      await sleep(10);
    assert.deepEqual(failures, []);
    assert.equal(work.size, 0);
    const elapsedMs = Math.round(clock() - start);
    await limited(streams, (i) =>
      open[i]({ kind: 'message_completed', message_id: messages[i], lifecycle_revision: 1 }),
    );
    const { complete, ...metrics } = await inspect('results');
    const result = {
      elapsedMs,
      send: report(sendMs),
      delivery: report(deliveryMs),
      receipts: report(receiptMs),
      list: report(listMs),
      delta: report(deltaMs),
      ack: report(ackMs),
      ...metrics,
    };
    console.log(JSON.stringify(result));
    assert.equal(sendMs.length, m);
    assert.equal(delivered.size, m);
    assert.equal(new Set(sentIds.values()).size, m);
    assert.deepEqual(delivered, sentIds);
    assert.equal(receiptMs.length, m);
    assert.equal(metrics.synchronous, 2);
    assert.equal(metrics.delivered, mode === 'agent' ? 0 : m);
    assert.equal(metrics.completedRelays, mode === 'agent' ? m : 0);
    assert.equal(metrics.history, history);
    assert.equal(metrics.messages, m);
    assert.equal(listMs.length, l);
    assert.equal(metrics.sockets, users);
    assert.equal(metrics.nodes, streams);
    assert.equal(metrics.deltas, d);
    assert.equal(ackMs.length, d);
    assert.equal(deltaMs.length, d);
    assert(seq.every((n) => n === hz * seconds));
    assert.equal(complete.length, streams);
    const text = Array.from({ length: hz * seconds }, (_, j) => chunk(j)).join('');
    assert(
      complete.every((row) => row.content === text),
      'persisted stream mismatch',
    );
    // Separate fan-out phase. Each recipient acknowledges only after delivery.
    if (users >= 16) {
      await inspect('group');
      const burstStart = clock();
      const group = await http(0, 'conversations/group/messages', { sender_user_id: 'u0', content: 'burst' });
      while (groupDeliveries.size < users && clock() < burstStart + 15000) await sleep(10);
      const fanoutMs = Math.round(clock() - burstStart);
      assert.equal(groupDeliveries.size, users);
      assert([...groupDeliveries.values()].every((id) => id === group.id));
      await limited(users - 1, (j) => http(j + 1, 'message-receipts', { message_ids: [group.id] }));
      const confirmedMs = Math.round(clock() - burstStart);
      await http(1, 'message-receipts', { message_ids: [], read_message_ids: [group.id] });
      await sleep(400);
      const detail = await http(0, 'conversations/group/messages/' + group.id);
      const receipts = detail.message.receipts;
      assert.equal(receipts.length, users - 1);
      assert.equal(new Set(receipts.map((r) => r.recipient_id)).size, users - 1);
      assert(receipts.every((r) => r.status === (r.recipient_id === 'u1' ? 'read' : 'received')));
      assert(groupHints > 0 && groupHints < users - 1);
      console.log(JSON.stringify({ fanoutMs, confirmedMs, groupHints, recipients: receipts.length }));
    }
    measuring = false;
    if (mode === 'agent') {
      // Keep a live turn open across a browser disconnect. The node reports
      // completion of a different user message between two retryable deltas.
      const { message_id } = await open[0]({
        kind: 'turn_start', agent_id: 'bot0', conversation_id: 'stream0', lifecycle_revision: 1,
      });
      const { max_event_id } = await http(0, 'sync?view=cursor');
      clients[0].close();
      await once(clients[0], 'close');
      const sent = await http(0, 'conversations/stream0/messages', { sender_user_id: 'u0', content: 'check resume' });
      const relay = await timeout(recoveryRelay.promise, 5000, 'recovery relay');
      assert.equal(relay.message.id, sent.id);
      const append = (text) => open[0]({
        kind: 'message_delta', message_id, delta_text: text, idempotency_key: 'resume-' + text, lifecycle_revision: 1,
      });
      const settle = () => open[0]({
        relay_task_id: relay.relay_task_id, delivery_status: 'completed',
      }, 'node.delivery_receipt');
      await Promise.all([append('🙌'), settle(), append('end')]);
      await Promise.all([append('end'), settle()]);
      const replay = [];
      await connect(0, max_event_id, (frame) => {
        if (frame.conversation_id === 'stream0') replay.push(frame);
      });
      assert.deepEqual(replay.map(f => f.event_type), [
        'message.created', 'message.delta', 'relay.delivery_receipt', 'message.delta',
      ]);
      assert.equal(replay[0].data.message_id, sent.id);
      assert.equal(replay[2].data.relay_task_id, relay.relay_task_id);
      assert.deepEqual([replay[1], replay[3]].map(f => [f.data.message_id, f.data.offset, f.data.delta_text]),
        [[message_id, 0, '🙌'], [message_id, 2, 'end']]);
      await open[0]({ kind: 'message_completed', message_id, lifecycle_revision: 1 });
      console.log('Verified Agent replay across in-flight deltas and repeated completion');
    }
    // Recover a disconnected recipient from a known high-water mark.
    const snapshot = await http(1, 'sync?view=cursor');
    clients[1].close();
    await once(clients[1], 'close');
    const sent = await http(0, 'conversations/dm0/messages', { sender_user_id: 'u0', content: 'recover' });
    let recovered = 0;
    await connect(1, snapshot.max_event_id, (frame) => {
      if (frame.event_type === 'message.created' && frame.data.message_id === sent.id) recovered++;
    });
    assert.equal(recovered, 1);
    assert.deepEqual(failures, []);
    console.log('Verified counts, offsets, final text and reconnect replay');
    assert(
      result.send.p95 < 200 && result.delivery.p95 < 500 && result.list.p95 < 300 && (!streams || result.delta.p95 < 200),
      'latency budget exceeded',
    );
  } finally {
    clearInterval(keepAlive);
  }
}
try {
  const [config] = await timeout(
    Promise.race([
      once(child, 'message'),
      exit.then(() => {
        throw Error('server exited');
      }),
    ]),
    60000,
    'startup',
  );
  await run(config);
} finally {
  for (const ws of sockets) ws.terminate();
  if (child.connected) child.disconnect();
  await Promise.race([exit, sleep(5000, undefined, { ref: false }).then(() => child.kill())]);
  await exit;
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
