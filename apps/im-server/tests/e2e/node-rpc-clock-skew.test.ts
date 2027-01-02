import { afterEach, expect, it, vi } from 'vitest';
import { WebRelayConnection, type RelayDiagnostic } from '@nano/channels';
import { bind, cleanups, start } from './helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
});

it('serves 6 consecutive Windows setup status RPCs and capabilities over real IM HTTP/WS under +120s positive node clock skew', async () => {
  const f = await start();
  const bound = await bind(f, 'win-skew-node');
  bound.socket.terminate();
  await new Promise((resolve) => bound.socket.once('close', resolve));

  // Shift wall clock ONLY in the Node/WebRelayConnection process (+120s ahead of the separate IM child process).
  const realDateNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => realDateNow() + 120_000);

  const diagnostics: RelayDiagnostic[] = [];
  const observedSetupFrames: Array<{ deadline_at?: unknown; timeout_ms?: unknown; request_id?: unknown }> = [];
  let relay!: WebRelayConnection;
  relay = new WebRelayConnection({
    url: f.base,
    credentials: () => ({
      accessToken: bound.runtime,
      registration: {
        node_id: bound.node,
        node_name: 'Windows Intranet PC',
        version: '0.5.1',
        release: { kind: 'managed', platform: 'desktop-win32-x64', version: '0.5.1' },
        agents: [],
        model_revision: 'rev-1',
        capabilities: {
          model_setup: true,
          agent_lifecycle_v1: true,
          agent_deletion_v1: true,
          work_edge_relay: true,
        },
      },
    }),
    onDiagnostic: (event) => diagnostics.push(event),
    onFrame: async (frame) => {
      if (frame.type === 'node.setup.request') {
        observedSetupFrames.push({
          deadline_at: frame.payload.deadline_at,
          timeout_ms: frame.payload.timeout_ms,
          request_id: frame.payload.request_id,
        });
        // Yield past OS timer ticks to verify serverRequests is never prematurely evicted by +120s clock skew.
        await new Promise((resolve) => setTimeout(resolve, 35));
        await relay.request('node.setup', {
          node_id: bound.node,
          request_id: String(frame.payload.request_id),
          revision: 'rev-1',
          services: [],
          models: [],
          catalog: [],
          default_model: '',
        });
        return;
      }
      if (frame.type === 'node.capabilities.resolve') {
        await new Promise((resolve) => setTimeout(resolve, 35));
        await relay.request('node.capabilities', {
          node_id: bound.node,
          request_id: String(frame.payload.request_id),
          capabilities: { models: [], skills: [], tools: [], features: [] },
        });
      }
    },
  });
  cleanups.push(() => relay.stop());

  await relay.start();
  expect(relay.clockSkewMs).toBeGreaterThanOrEqual(115_000);
  expect(
    diagnostics.some((d) => d.event === 'ready' && typeof d.clock_skew_ms === 'number' && d.clock_skew_ms >= 115_000),
  ).toBe(true);

  // Replicate the exact 6-consecutive-POST repro from the Windows intranet incident.
  for (let i = 0; i < 6; i++) {
    const t0 = realDateNow();
    const res = await f.http('POST', `/im/v1/nodes/${bound.node}/setup`, { action: 'status' }, f.tokens.alice);
    expect(res.status, `attempt ${i + 1}: ${JSON.stringify(res.body)}`).toBe(200);
    expect(res.body).toMatchObject({ revision: 'rev-1', services: [] });
    expect(realDateNow() - t0).toBeLessThan(5_000);
  }
  expect(observedSetupFrames).toHaveLength(6);
  for (const frame of observedSetupFrames) {
    expect(frame.timeout_ms).toBe(60_000);
    expect(typeof frame.deadline_at).toBe('number');
  }

  const caps = await f.http('GET', `/im/v1/nodes/${bound.node}/capabilities`, undefined, f.tokens.alice);
  expect(caps.status, JSON.stringify(caps.body)).toBe(200);
}, 30_000);
