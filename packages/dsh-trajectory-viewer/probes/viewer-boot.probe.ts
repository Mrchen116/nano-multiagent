// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { expect, it, vi } from 'vitest';

it('renders a retained conversation and pages through the built shell after ready', async ({ onTestFinished }) => {
  const dist = resolve('packages/dsh-trajectory-viewer/dist');
  const { rev } = JSON.parse(readFileSync(resolve(dist, 'manifest.json'), 'utf8'));
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const { port1, port2 } = new MessageChannel();
  onTestFinished(() => {
    window.dispatchEvent(new Event('pagehide'));
    port1.close();
    port2.close();
    root.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    for (const node of nodes) {
      if (!(node instanceof HTMLScriptElement)) { append(node); continue; }
      new Function(readFileSync(resolve(dist, new URL(node.src).pathname.slice(1)), 'utf8'))();
      node.dispatchEvent(new Event('load'));
    }
  });
  const sessionId = 'fixture';
  const projections = { asOfSeq: 1, values: {} };
  const user = (seq: number, text: string) => ({ type: 'event', event: {
    seq, type: 'user/message', time: 1000 + seq, surfaceOp: 'append',
    data: { id: String(seq), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] },
  } });
  const follow = {
    type: 'snapshot', header: { id: sessionId, version: 1, createdAt: 1000, isSeeded: false },
    cursor: 1, hasMore: true, records: [user(1, 'Current input')], projections, assistantStream: { revision: 0 },
  };
  const calls: Record<string, unknown> = {
    'session/list': { items: [{ sessionId, agentAvailable: false, running: false, blank: false, updatedAt: 1001,
      projections: { kind: 'sequenced', ...projections } }] },
    'trajectory/runs': [],
    'session/page': { records: [user(0, 'Older input')], hasMore: false, cursor: 1 },
  };
  const streams: Record<string, unknown> = {
    'session/control': { type: 'baseline', value: { projections: { [sessionId]: projections } } },
    'session/follow': follow,
  };
  port1.on('message', ({ type, method, requestId }) => {
    if (type === 'next' || type === 'abort') return;
    const value = type === 'open'
      ? { streamId: method, initialBatch: { frames: [streams[method]], done: false } }
      : { ok: true, value: calls[method] };
    port1.postMessage({ type: 'result', requestId, value });
  });
  const status = vi.spyOn(window, 'postMessage');
  await import('../dist/boot.js');
  window.dispatchEvent(new MessageEvent('message', {
    source: window, ports: [port2 as unknown as MessagePort],
    data: { type: 'nano-trajectory-init', sessionId, active: true, language: 'en', theme: 'light',
      assetBase: location.href, version: rev },
  }));
  await vi.waitFor(() => expect(status.mock.calls.map(([message]) => message)).toContainEqual({
    type: 'viewer-status', state: 'ready',
  }));
  // The controller can be ready with a populated journal but no conversation projection.
  await vi.waitFor(() => expect(root.querySelector('table')?.textContent).toContain('Current input'));
  root.querySelector<HTMLButtonElement>('button[aria-label="Load earlier history"]')!.click();
  await vi.waitFor(() => expect(root.querySelector('table')?.textContent).toContain('Older input'));
});
