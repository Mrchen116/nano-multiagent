import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteNodeAcpWorker,
  refreshNodeWorkers,
  updateNodeRuntimeSettings,
  upsertNodeAcpWorker,
} from '../src/node-control-helpers.js';
import type { ImContext } from '../src/context.js';
import { openDatabase } from '../src/db.js';
import {
  CLI_PROBE_REQUEST_TIMEOUT_MS,
  MODEL_SETUP_ACTION_TIMEOUT_MS,
  NODE_CONTROL_MUTATION_TIMEOUT_MS,
  NodeRpc,
} from '../src/node-rpc.js';

afterEach(() => {
  vi.useRealTimers();
});

function createRpcFixture(options?: { windows?: boolean }) {
  let activeConnection: object | undefined = {};
  let isWindows = options?.windows ?? false;
  const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const transport = {
    windows: () => isWindows,
    current: () => activeConnection,
    updating: () => false,
    send: (_nodeId: string, frame: { type: string; payload: object }) => {
      if (!activeConnection) return false;
      sent.push(frame as { type: string; payload: Record<string, unknown> });
      return true;
    },
  };
  const rpc = new NodeRpc(transport);
  return {
    get connection() {
      return activeConnection!;
    },
    setConnection(next: object | undefined) {
      activeConnection = next;
    },
    setWindows(next: boolean) {
      isWindows = next;
    },
    sent,
    transport,
    rpc,
  };
}

function createControlHelperContext(rpc: NodeRpc<object>, getConnection: () => object | undefined) {
  const ownerId = 'owner-1';
  const nodeId = 'node-win-1';
  const db = openDatabase(':memory:');
  db.prepare(
    "INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES(?,?,?,?,'active',?)",
  ).run(ownerId, 'owner1', 'Owner 1', ownerId, '2026-12-20T00:00:00.000Z');
  db.prepare('INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,?,?)').run(
    nodeId,
    ownerId,
    'Win PC',
    'online',
  );
  db.prepare(
    'INSERT INTO node_binding_state(node_id,owner_id,node_epoch,runtime_token_hash) VALUES(?,?,?,?)',
  ).run(nodeId, ownerId, 3, 'hash-1');

  const nodes = {
    get(id: string) {
      if (id !== nodeId) return undefined;
      const conn = getConnection();
      if (!conn) return undefined;
      return Object.assign(conn, {
        node_id: nodeId,
        owner_id: ownerId,
        node_epoch: 3,
        agent_settings_v1: true,
        socket: { readyState: 1 },
      });
    },
  };
  const ctx = {
    db,
    gateway: {
      nodes,
      valid: () => true,
      request: rpc.request,
    } as unknown as ImContext['gateway'],
    updates: {
      gate: () => undefined,
    } as unknown as ImContext['updates'],
  } as ImContext;
  return { ctx, close: () => db.close() };
}

describe('NodeRpc Windows runtime restart/reconnect timeout budgets (IM-1)', () => {
  it('grants 60s timeout and deadline_at to agent.runtime.restart and agent.runtime.reconnect on Windows while keeping 45s on POSIX', async () => {
    vi.useFakeTimers();
    const win = createRpcFixture({ windows: true });
    const winConn = win.connection;

    const restartPromise = win.rpc.request('node-win-1', 'agent.runtime.restart', {
      request_id: 'win-restart',
      agent_id: 'agent-1',
      lifecycle_revision: 2,
    });
    const reconnectPromise = win.rpc.request('node-win-1', 'agent.runtime.reconnect', {
      request_id: 'win-reconnect',
      agent_id: 'agent-1',
      lifecycle_revision: 2,
      runtime_verification: { ticket: 'ticket-1' },
    });

    expect(win.sent[0]).toMatchObject({
      type: 'agent.runtime.restart',
      payload: {
        request_id: 'win-restart',
        deadline_at: Date.now() + 60_000,
      },
    });
    expect(win.sent[1]).toMatchObject({
      type: 'agent.runtime.reconnect',
      payload: {
        request_id: 'win-reconnect',
        deadline_at: Date.now() + 60_000,
      },
    });

    // Must remain alive past both the 10s default fallback and the 45s POSIX budget.
    await vi.advanceTimersByTimeAsync(50_000);
    expect(
      win.rpc.accept(winConn, 'agent.runtime.restart.result', {
        request_id: 'win-restart',
        ok: true,
        resumed: true,
      }),
    ).toBe(true);
    expect(
      win.rpc.accept(winConn, 'agent.runtime.reconnect.result', {
        request_id: 'win-reconnect',
        ok: true,
      }),
    ).toBe(true);

    await expect(restartPromise).resolves.toMatchObject({ ok: true, resumed: true });
    await expect(reconnectPromise).resolves.toMatchObject({ ok: true });
    win.rpc.close();

    // Verify POSIX retains 45s budget.
    const posix = createRpcFixture({ windows: false });
    const posixRestart = posix.rpc.request('node-posix-1', 'agent.runtime.restart', {
      request_id: 'posix-restart',
      agent_id: 'agent-1',
      lifecycle_revision: 1,
    });
    expect(posix.sent[0]).toMatchObject({
      type: 'agent.runtime.restart',
      payload: {
        request_id: 'posix-restart',
        deadline_at: Date.now() + 45_000,
      },
    });
    const posixTimedOut = expect(posixRestart).rejects.toMatchObject({ statusCode: 504 });
    await vi.advanceTimersByTimeAsync(45_000);
    await posixTimedOut;
    posix.rpc.close();
  });
});

describe('NodeRpc disconnect cleanup, AbortSignal support, and 15s control mutation timeouts (IM-7)', () => {
  it('immediately rejects non-durable control waiters with 503 node_offline on disconnect while preserving durable configuration waiters', async () => {
    vi.useFakeTimers();
    const fx = createRpcFixture({ windows: true });
    const originalConn = fx.connection;

    const verifyReq = fx.rpc.request('node-win-1', 'node.runtime.verify', {
      request_id: 'verify-1',
      action: 'verify',
      verification_id: 'v-1',
      main_runtime: 'codex',
    });
    const restartReq = fx.rpc.request('node-win-1', 'agent.runtime.restart', {
      request_id: 'restart-1',
      agent_id: 'agent-1',
      lifecycle_revision: 1,
    });
    const refreshReq = fx.rpc.request('node-win-1', 'node.workers.refresh', {
      request_id: 'refresh-1',
    });
    const durableApply = fx.rpc.request('node-win-1', 'agent.config.apply', {
      request_id: 'durable-apply-1',
      operation_id: 'op-1',
      candidate_fingerprint: 'fp-2',
      expected_previous_fingerprint: 'fp-1',
      agent: { agent_id: 'agent-1' },
    });

    let durableSettled = false;
    void durableApply.then(
      () => {
        durableSettled = true;
      },
      () => {
        durableSettled = true;
      },
    );

    const verifyOffline = expect(verifyReq).rejects.toMatchObject({
      statusCode: 503,
      code: 'node_offline',
    });
    const restartOffline = expect(restartReq).rejects.toMatchObject({
      statusCode: 503,
      code: 'node_offline',
    });
    const refreshOffline = expect(refreshReq).rejects.toMatchObject({
      statusCode: 503,
      code: 'node_offline',
    });

    fx.setConnection(undefined);
    fx.rpc.disconnect(originalConn);

    await Promise.all([verifyOffline, restartOffline, refreshOffline]);
    expect(durableSettled).toBe(false);
    // Non-inspection commands must never emit node.request.cancel frames.
    expect(fx.sent.some(frame => frame.type === 'node.request.cancel')).toBe(false);

    // Durable configuration waiter still expires on its normal 60s Windows mutation timer.
    const durableTimedOut = expect(durableApply).rejects.toMatchObject({ statusCode: 504 });
    await vi.advanceTimersByTimeAsync(60_000);
    await durableTimedOut;
    fx.rpc.close();
  });

  it('honors AbortSignal for non-durable control requests and consumes late replies without hanging timers', async () => {
    vi.useFakeTimers();
    const fx = createRpcFixture({ windows: false });
    const conn = fx.connection;
    const controller = new AbortController();

    const pending = fx.rpc.request('node-win-1', 'node.workers.refresh', { request_id: 'abort-refresh' }, controller.signal);
    const customReason = Object.assign(new Error('Caller aborted refresh'), { statusCode: 504, code: 'caller_timeout' });
    const rejected = expect(pending).rejects.toBe(customReason);
    controller.abort(customReason);
    await rejected;

    expect(vi.getTimerCount()).toBe(0);
    expect(fx.sent.some(frame => frame.type === 'node.request.cancel')).toBe(false);
    // Late reply arriving on the live socket after abort must be consumed cleanly instead of rejected as unsupported.
    expect(
      fx.rpc.accept(conn, 'node.workers.refresh.result', {
        request_id: 'abort-refresh',
        worker_runtimes: [],
      }),
    ).toBe(true);
    fx.rpc.close();
  });

  it('gives updateNodeRuntimeSettings and deleteNodeAcpWorker the full 15s budget and structured timeout/offline errors', async () => {
    vi.useFakeTimers();
    const fx = createRpcFixture({ windows: false });
    let currentConn: object | undefined = fx.connection;
    const { ctx, close } = createControlHelperContext(fx.rpc, () => currentConn);
    try {

    // 1. Succeeds when node replies at 12s (> old 10s NodeRpc default, < 15s budget).
    const settingsSlowOk = updateNodeRuntimeSettings(ctx, 'owner-1', 'node-win-1', {
      tool_approval_model: 'provider/model-a',
    });
    expect(NODE_CONTROL_MUTATION_TIMEOUT_MS).toBe(15_000);
    expect(fx.sent[0]).toMatchObject({
      type: 'node.runtime_settings.update',
      payload: {
        tool_approval_model: 'provider/model-a',
        deadline_at: Date.now() + 15_000,
      },
    });
    await vi.advanceTimersByTimeAsync(12_000);
    const settingsReqId = String(fx.sent[0]!.payload.request_id);
    expect(
      fx.rpc.accept(currentConn!, 'node.runtime_settings.update.result', {
        request_id: settingsReqId,
        worker_runtimes: [],
        tool_approval_model: 'provider/model-a',
      }),
    ).toBe(true);
    await expect(settingsSlowOk).resolves.toMatchObject({
      node_id: 'node-win-1',
      tool_approval_model: 'provider/model-a',
    });

    // 2. Produces structured 504 runtime_settings_timeout at 15s (not unstructured 10s timeout).
    const settingsTimeout = updateNodeRuntimeSettings(ctx, 'owner-1', 'node-win-1', {
      tool_approval_model: null,
    });
    const settingsTimeoutAssertion = expect(settingsTimeout).rejects.toMatchObject({
      statusCode: 504,
      detail: {
        code: 'runtime_settings_timeout',
        message: 'Node runtime settings update timed out',
      },
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await settingsTimeoutAssertion;

    // 3. Produces structured 504 acp_worker_timeout at 15s for deleteNodeAcpWorker.
    const deleteTimeout = deleteNodeAcpWorker(ctx, 'owner-1', 'node-win-1', 'acp:custom-test');
    const deleteTimeoutAssertion = expect(deleteTimeout).rejects.toMatchObject({
      statusCode: 504,
      detail: {
        code: 'acp_worker_timeout',
        message: 'Custom ACP worker delete timed out',
      },
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await deleteTimeoutAssertion;

    // 4. Produces structured 504 worker_refresh_timeout and acp_worker_timeout at 60s.
    const refreshTimeout = refreshNodeWorkers(ctx, 'owner-1', 'node-win-1', { structuredErrors: true });
    const upsertTimeout = upsertNodeAcpWorker(ctx, 'owner-1', 'node-win-1', 'acp:custom-test', {
      display_name: 'Custom Test',
      command: 'custom-acp',
      args: [],
    });
    const refreshTimeoutAssertion = expect(refreshTimeout).rejects.toMatchObject({
      statusCode: 504,
      detail: {
        code: 'worker_refresh_timeout',
        message: 'Worker refresh timed out',
      },
    });
    const upsertTimeoutAssertion = expect(upsertTimeout).rejects.toMatchObject({
      statusCode: 504,
      detail: {
        code: 'acp_worker_timeout',
        message: 'Custom ACP worker save timed out',
      },
    });
    await vi.advanceTimersByTimeAsync(CLI_PROBE_REQUEST_TIMEOUT_MS);
    await Promise.all([refreshTimeoutAssertion, upsertTimeoutAssertion]);

    // 5. Mid-flight disconnect maps immediately to structured 503 node_offline.
    const disconnectingRefresh = refreshNodeWorkers(ctx, 'owner-1', 'node-win-1', { structuredErrors: true });
    const disconnectingSettings = updateNodeRuntimeSettings(ctx, 'owner-1', 'node-win-1', {
      tool_approval_model: null,
    });
    const refreshOfflineAssertion = expect(disconnectingRefresh).rejects.toMatchObject({
      statusCode: 503,
      detail: {
        code: 'node_offline',
        message: 'target_node_id is not connected',
      },
    });
    const settingsOfflineAssertion = expect(disconnectingSettings).rejects.toMatchObject({
      statusCode: 503,
      detail: {
        code: 'node_offline',
        message: 'target_node_id is not connected',
      },
    });
    const droppedConn = currentConn!;
    currentConn = undefined;
    fx.setConnection(undefined);
    fx.rpc.disconnect(droppedConn);
    await Promise.all([refreshOfflineAssertion, settingsOfflineAssertion]);
    expect(vi.getTimerCount()).toBe(0);
    fx.rpc.close();
    } finally {
      close();
    }
  });

  it('grants 30s timeout to non-Windows slow node.setup.request actions and absorbs late node.setup / node.browser replies', async () => {
    vi.useFakeTimers();
    const posix = createRpcFixture({ windows: false });
    const conn = posix.connection;

    const discoverReq = posix.rpc.request('node-posix-1', 'node.setup.request', {
      request_id: 'discover-1',
      action: 'discover',
      protocol: 'openai-completions',
      base_url: 'http://10.0.2.2:18082/v1',
    });
    expect(posix.sent[0]).toMatchObject({
      type: 'node.setup.request',
      payload: {
        request_id: 'discover-1',
        deadline_at: Date.now() + MODEL_SETUP_ACTION_TIMEOUT_MS,
      },
    });

    // Must remain alive past the 10s default timeout.
    await vi.advanceTimersByTimeAsync(15_000);
    const discoverTimedOut = expect(discoverReq).rejects.toMatchObject({ statusCode: 504 });
    await vi.advanceTimersByTimeAsync(MODEL_SETUP_ACTION_TIMEOUT_MS - 15_000);
    await discoverTimedOut;

    // Late replies after timeout must be consumed instead of rejected as unsupported frames.
    expect(posix.rpc.accept(conn, 'node.setup', { request_id: 'discover-1', ok: true })).toBe(true);
    expect(posix.rpc.accept(conn, 'node.browser', { request_id: 'browser-late', ok: true })).toBe(true);

    // refresh_cli keeps 60s and Windows keeps 60s.
    const refreshReq = posix.rpc.request('node-posix-1', 'node.setup.request', {
      request_id: 'refresh-cli-1',
      action: 'refresh_cli',
    });
    expect(posix.sent[1]).toMatchObject({
      type: 'node.setup.request',
      payload: {
        request_id: 'refresh-cli-1',
        deadline_at: Date.now() + CLI_PROBE_REQUEST_TIMEOUT_MS,
      },
    });
    const refreshTimedOut = expect(refreshReq).rejects.toMatchObject({ statusCode: 504 });
    await vi.advanceTimersByTimeAsync(CLI_PROBE_REQUEST_TIMEOUT_MS);
    await refreshTimedOut;
    posix.rpc.close();
  });
});
