// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { areTrajectoryRunsEqual, useRunNavigation } from '../src/client/use-run-navigation';

const disposals: (() => void)[] = [];
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); vi.unstubAllGlobals(); });

async function viewFixture(softFailure = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  function View(props: any) {
    const state = useRunNavigation(props, props.sessionId, true);
    return React.createElement('div', {},
      state.loadError && React.createElement('div', {role:'alert'}, state.loadError, React.createElement('button', {'data-retry-range':'', onClick:state.retry}, 'retry')),
      state.blocked ? 'Loading' : props.useTrajectory((s:any)=>s.eventNodes[0]?.content[0]?.text));
  }
  const run = { runId: 'older-epoch', sessionId: 'child', parentSessionId: 'parent', provider: 'fork', kind: 'tool', delegation: 'foreground', state: 'completed', startSeq: 40, endSeq: 60, startedAt: 4000, endedAt: 6000 };
  const empty = { eventNodes: [], requests: [], runningCalls: [], partial: null, eventLocations: new Map(), callSchemas: new Map() };
  const oldWindow = { ...empty, eventNodes: [{ kind: 'user', seq: 40, time: 4000, content: [{ type: 'text', text: 'Older execution input' }] }] };
  let first = 20, snapshot = empty;
  let hasMore = true;
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  disposals.push(() => { React.act(() => root.unmount()); container.remove(); });
  let render: () => void;
  const loadThrough = vi.fn(async () => { if (softFailure) return; first = 1; hasMore = false; snapshot = oldWindow; render(); });
  const props = { sessionId: 'child', initialRunId: run.runId, parentSessionId: 'parent',
    useTrajectory: (select: Function) => select(snapshot),
    useSession: (select: Function) => select({ hasMore: true, openState: 'open', loadingOlder: false }),
    readRuns: async () => [run], firstSeq: () => first, hasMore: () => hasMore, loadThrough,
    loadOlder: vi.fn(), isActive: () => true, loadImage: vi.fn(), navigate: vi.fn(), openNative: vi.fn(), publishPosition: vi.fn(),
  };
  render = () => root.render(React.createElement(View!, props));
  await React.act(async () => { render(); });
  return { container, loadThrough, resync: async () => {
    first = 20; hasMore = true; snapshot = empty;
    await React.act(async () => { render(); });
  }, recover: async () => { softFailure = false; await React.act(async () => { (container.querySelector('[data-retry-range]') as HTMLButtonElement)?.click(); }); } };
}

it('reloads an older execution after the official same-session window is replaced', async () => {
  const f = await viewFixture();
  expect(f.loadThrough).toHaveBeenCalledWith(0);
  expect(f.loadThrough).toHaveBeenCalledTimes(1);
  expect(f.container.textContent).toContain('Older execution input');
  await f.resync();
  expect(f.loadThrough).toHaveBeenCalledTimes(2);
  expect(f.container.textContent).toContain('Older execution input');
});

it('makes a soft paging failure explicit and lets the reader retry the original range', async () => {
  const f = await viewFixture(true);
  expect(f.container.querySelector('[role=alert]')?.textContent).toContain('尚未完整加载会话历史');
  expect(f.loadThrough).toHaveBeenCalledTimes(1);
  await f.recover();
  expect(f.loadThrough).toHaveBeenCalledTimes(2);
  expect(f.container.textContent).toContain('Older execution input');
  expect(f.container.querySelector('[data-retry-range]')).toBeNull();
});

it('preserves runs and verified run references across 2s idle polls until run facts actually change', async () => {
  vi.useFakeTimers();
  disposals.push(() => vi.useRealTimers());
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  let currentRuns = [
    {
      runId: 'epoch-1',
      sessionId: 'child',
      parentSessionId: 'parent',
      provider: 'fork',
      kind: 'tool' as const,
      delegation: 'foreground' as const,
      state: 'running' as const,
      startSeq: 10,
      startedAt: 1000,
    },
  ];
  expect(areTrajectoryRunsEqual(currentRuns, currentRuns.map(item => ({ ...item })))).toBe(true);
  expect(
    areTrajectoryRunsEqual(
      currentRuns,
      currentRuns.map(item => ({ ...item, state: 'completed' as const, endSeq: 25 })),
    ),
  ).toBe(false);

  const observedRuns: (readonly unknown[])[] = [];
  const observedRun: unknown[] = [];
  const readRuns = vi.fn(async () => currentRuns.map(item => ({ ...item })));

  function Probe({ nav }: { nav: any }) {
    const state = useRunNavigation(nav, 'child', true);
    observedRuns.push(state.runs);
    observedRun.push(state.run);
    return React.createElement('div', {}, state.run?.state ?? 'none');
  }

  const nav = {
    initialRunId: 'epoch-1',
    parentSessionId: 'parent',
    readRuns,
    firstSeq: () => 1,
    hasMore: () => false,
    lastSeq: () => 30,
    loadThrough: vi.fn(async () => undefined),
    isActive: () => true,
    navigate: vi.fn(),
  };

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(() => {
    React.act(() => root.unmount());
    container.remove();
  });

  await React.act(async () => {
    root.render(React.createElement(Probe, { nav }));
  });
  expect(readRuns).toHaveBeenCalledTimes(1);
  const hydratedRuns = observedRuns.at(-1);
  const hydratedRun = observedRun.at(-1);
  const renderCountAfterHydration = observedRuns.length;

  // Advance through three 2s idle polls returning fresh clones of identical TrajectoryRun[]
  for (let tick = 0; tick < 3; tick++) {
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
  }
  expect(readRuns).toHaveBeenCalledTimes(4);
  expect(observedRuns.length).toBe(renderCountAfterHydration);
  expect(observedRuns.at(-1)).toBe(hydratedRuns);
  expect(observedRun.at(-1)).toBe(hydratedRun);

  // Mutate a run field and advance one more poll: state must update
  currentRuns = [{ ...currentRuns[0]!, state: 'completed' as const, endSeq: 25, endedAt: 3000 } as any];
  await React.act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(readRuns).toHaveBeenCalledTimes(5);
  expect(observedRuns.at(-1)).not.toBe(hydratedRuns);
  expect(container.textContent).toBe('completed');
});
