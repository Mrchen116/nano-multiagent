import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentTrajectory } from './agent-trajectory';
import { useAuthStore } from '../../auth/auth-store';

const reads = vi.hoisted(() => ({ cached: vi.fn(), prepare: vi.fn() }));
vi.mock('../../auth/auth-fetch', () => ({ authFetch: (...args: unknown[]) => reads.prepare(...args) }));
vi.mock('../../auth/page-bootstrap', () => ({ takePageRead: (...args: unknown[]) => reads.cached(...args) }));
class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  onerror?: () => void;
  send = vi.fn();
  close = vi.fn();
  constructor(readonly url: string) { Socket.instances.push(this); }
}
const channels: { port1: ReturnType<typeof port>; port2: ReturnType<typeof port> }[] = [];
const port = () => ({ close: vi.fn(), start: vi.fn(), postMessage: vi.fn(), onmessage: null });
function message(frame: HTMLIFrameElement, data: unknown) {
  act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data })));
}
async function connect(frame: HTMLIFrameElement, index: number) {
  await waitFor(() => expect(Socket.instances.length).toBeGreaterThan(index));
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {});
  act(() => Socket.instances[index].onmessage?.({ data: JSON.stringify({ type: 'ready', version: '0.2.2-rc.5' }) }));
  message(frame, { type: 'nano-trajectory-ready' });
}
afterEach(() => vi.useRealTimers());

beforeEach(() => {
  reads.cached.mockReset();
  reads.prepare.mockReset().mockImplementation(async () => new Response(JSON.stringify({ ticket: 'readonly-ticket', expires_in: 15, expires_at: Date.now() + 15000 })));
  Socket.instances = [];
  channels.length = 0;
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('MessageChannel', class { port1 = port(); port2 = port(); constructor() { channels.push(this); } });
  useAuthStore.setState({ user: { id: 'reader' } as never, accessToken: 'viewer-token', revision: 1 });
});

it('keeps each parent frame when entering nested runs and releases popped and revoked observations', async () => {
  const active = vi.fn();
  const { container } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onActiveSessionChange={active} onBack={() => {}} />);
  const parent = container.querySelector('iframe')!;
  await connect(parent, 0);
  message(parent, { type: 'viewer-navigate', run: { runId: 'run-one', parentSessionId: 'main', sessionId: 'child', label: '计算' } });
  await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(2));
  expect(parent).not.toBeVisible();
  expect(active).toHaveBeenLastCalledWith('child', '计算');
  const child = container.querySelectorAll('iframe')[1];
  await connect(child, 1);
  message(child, { type: 'viewer-navigate', run: { runId: 'run-two', parentSessionId: 'child', sessionId: 'nested', label: '核对' } });
  await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(3));
  await connect(container.querySelectorAll('iframe')[2], 2);
  fireEvent.click(screen.getByRole('button', { name: '返回发起点' }));
  expect(container.querySelectorAll('iframe')[1]).toBe(child);
  expect(child).toBeVisible();
  expect(active).toHaveBeenLastCalledWith('child', '计算');
  expect(Socket.instances[2].close).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '返回发起点' }));
  expect(container.querySelector('iframe')).toBe(parent);
  expect(parent).toBeVisible();
  expect(active).toHaveBeenLastCalledWith('main', '当前执行');
  expect(Socket.instances[0].close).not.toHaveBeenCalled();
  message(parent, { type: 'viewer-navigate', run: { runId: 'run-one', parentSessionId: 'main', sessionId: 'child', label: '计算' } });
  await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(2));
  await connect(container.querySelectorAll('iframe')[1], 3);
  act(() => Socket.instances[3].onclose?.({ code: 1008, reason: '资格失效' }));
  expect(container.querySelector('iframe')).toBeNull();
  expect(Socket.instances[0].close).toHaveBeenCalled();
});

it('ignores foreign sources and mismatched parent targets and clears the stack on identity changes', async () => {
  const { container } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={() => {}} />);
  const parent = container.querySelector('iframe')!;
  await connect(parent, 0);
  const data = { type: 'viewer-navigate', run: { runId: 'run', parentSessionId: 'main', sessionId: 'child' } };
  act(() => window.dispatchEvent(new MessageEvent('message', { source: window, data })));
  message(parent, { ...data, run: { ...data.run, parentSessionId: 'unrelated' } });
  expect(container.querySelectorAll('iframe')).toHaveLength(1);
  message(parent, data);
  await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(2));
  act(() => useAuthStore.getState().clear());
  expect(container.querySelector('iframe')).toBeNull();
  expect(Socket.instances[0].close).toHaveBeenCalled();
});

it.each([false, true])('keeps fragmented reads pending until the final fragment (final=%s)', async final => {
  const { container } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={() => {}} />);
  await connect(container.querySelector('iframe')!, 0);
  const channel = channels[0];
  act(() => (channel.port1.onmessage as unknown as (event: { data: unknown }) => void)({ data: { type: 'call', requestId: 'page', method: 'session/page' } }));
  const part = { type: 'trajectory-fragment', requestId: 'page', transferId: 'transfer', index: 0, final, data: 'partial' };
  act(() => Socket.instances[0].onmessage?.({ data: JSON.stringify(part) }));
  expect(channel.port1.postMessage).toHaveBeenCalledWith(part);
  channel.port1.postMessage.mockClear();
  act(() => Socket.instances[0].onclose?.({ code: 1011, reason: '断开' }));
  if (final) expect(channel.port1.postMessage).not.toHaveBeenCalled();
  else expect(channel.port1.postMessage).toHaveBeenCalledWith({ type: 'error', requestId: 'page', code: 'trajectory_disconnected', message: '断开' });
});


it.each([false, true])('uses a current prepared capability once, expired=%s', async expired => {
  reads.cached.mockReturnValueOnce(new Response(JSON.stringify({ ticket: 'prepared-ticket', expires_in: 15, expires_at: Date.now() + (expired ? -1 : 15000) })));
  const { container } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={() => {}} />);
  const frame = container.querySelector('iframe')!;
  await connect(frame, 0);
  expect(reads.cached).toHaveBeenCalledWith('/im/v1/agents/agent/trajectory/prepare?session_id=main', 'viewer-token');
  if (expired) expect(reads.prepare).toHaveBeenCalledWith('/im/v1/agents/agent/trajectory/prepare', { method: 'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({session_id:'main'}) });
  else expect(reads.prepare).not.toHaveBeenCalled();
  expect(new URL(Socket.instances[0].url).searchParams.get('ticket')).toBe(expired ? 'readonly-ticket' : 'prepared-ticket');
  const init = vi.mocked(frame.contentWindow!.postMessage).mock.calls[0][0];
  expect(init).not.toHaveProperty('ticket');
  expect(init).not.toHaveProperty('access_token');
});


it('does not initialize a late iframe with catalog data after its read connection closes',async()=>{
  const {container}=render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={()=>{}} />);
  const frame=container.querySelector('iframe')!;
  await waitFor(()=>expect(Socket.instances).toHaveLength(1));
  const delivered=vi.spyOn(frame.contentWindow!,'postMessage').mockImplementation(()=>{});
  act(()=>Socket.instances[0].onmessage?.({data:JSON.stringify({type:'ready',version:'0.2.2-rc.5',initialCatalog:{capturedAt:Date.now(),result:{ok:true,value:{items:[{sessionId:'main'}]}}}})}));
  vi.useFakeTimers();
  act(()=>{Socket.instances[0].readyState=3;Socket.instances[0].onclose?.({code:1008,reason:'访问资格已失效'});});
  message(frame,{type:'nano-trajectory-ready'});
  expect(delivered).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(reads.prepare).toHaveBeenCalledTimes(1);
  expect(Socket.instances).toHaveLength(1);
});

it('hides failed initial loading, restores the viewer on retry and retains initialized content on interruption', async () => {
  const { container } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={() => {}} />);
  const initial = container.querySelector('iframe')!;
  await waitFor(() => expect(Socket.instances).toHaveLength(1));
  act(() => Socket.instances[0].onclose?.({ code: 1011, reason: '节点读取失败' }));
  expect(screen.getByRole('status')).toHaveTextContent('节点读取失败');
  expect(initial).not.toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  const retried = container.querySelector('iframe')!;
  await connect(retried, 1);
  message(retried, { type: 'viewer-status', state: 'ready' });
  expect(retried).toBeVisible();
  act(() => Socket.instances[1].onerror?.());
  expect(screen.getByRole('button', { name: '重新读取' })).toBeVisible();
  expect(retried).toBeVisible();
});


it('automatically opens a fresh read connection after readiness timeout and restores the viewer without a click', async () => {
  const { container } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={() => {}} />);
  await waitFor(() => expect(Socket.instances).toHaveLength(1));
  vi.useFakeTimers();
  act(() => Socket.instances[0].onclose?.({ code: 1013, reason: '轨迹读取超时，请重新读取' }));
  expect(screen.getByRole('status')).toHaveTextContent('自动');
  expect(screen.queryByRole('button', { name: '重新读取' })).toBeNull();
  expect(container.querySelector('iframe')).not.toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(Socket.instances).toHaveLength(2);
  expect(Socket.instances[0].close).toHaveBeenCalled();
  expect(reads.prepare).toHaveBeenCalledTimes(2);
  expect(reads.prepare.mock.calls.every(([path]) => path === '/im/v1/agents/agent/trajectory/prepare')).toBe(true);
  vi.useRealTimers();
  const restored = container.querySelector('iframe')!;
  await connect(restored, 1);
  message(restored, { type: 'viewer-status', state: 'ready' });
  expect(restored).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('已连接');
});

it('bounds automatic readiness retries, allows a fresh manual cycle and cancels retries on exit', async () => {
  const { container, unmount } = render(<AgentTrajectory agentId="agent" sessionId="main" positions={{}} onBack={() => {}} />);
  await waitFor(() => expect(Socket.instances).toHaveLength(1));
  vi.useFakeTimers();
  for (let index = 0; index < 3; index++) {
    expect(Socket.instances).toHaveLength(index + 1);
    act(() => Socket.instances[index].onclose?.({ code: 1013, reason: '轨迹读取超时，请重新读取' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  }
  expect(Socket.instances).toHaveLength(3);
  expect(container.querySelector('iframe')).not.toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('自动重试后仍无法读取');
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  await act(async () => {});
  expect(Socket.instances).toHaveLength(4);
  act(() => Socket.instances[3].onclose?.({ code: 1013, reason: '轨迹读取超时，请重新读取' }));
  expect(screen.getByRole('status')).toHaveTextContent('自动');
  unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(Socket.instances).toHaveLength(4);
});
