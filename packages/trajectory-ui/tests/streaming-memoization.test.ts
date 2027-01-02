// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { TrajectoryRun } from '@nano/product-contracts';
import type { TrajectorySnapshot } from '@deepseek-ai/dsh-client-ui-trajectory/src/client/trajectory-contract.ts';

execFileSync(process.execPath, [
  createRequire(import.meta.url).resolve('../materialize-fork.mjs'),
]);

const capturedTableProps: Array<{
  turns: unknown;
  streamingCells: readonly { previewMarkdown?: string; outputDetail?: string }[];
}> = [];
const capturedTimelineTurns: unknown[] = [];

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  extractMarkdownPlainText: (text: string) => text,
}));

vi.mock('@deepseek-ai/dsh-client-ui-trajectory/src/client/TrajectoryToolbar.tsx', () => ({
  TrajectoryToolbar: () => React.createElement('div', { 'data-toolbar': '' }),
}));

vi.mock('../src/client/generated/TrajectoryTimeline.tsx', () => ({
  TrajectoryTimeline: (props: { turns: unknown }) => {
    capturedTimelineTurns.push(props.turns);
    return React.createElement('div', { 'data-timeline': '' });
  },
}));

vi.mock('../src/client/generated/TrajectoryTable.tsx', () => ({
  TrajectoryTable: (props: {
    turns: unknown;
    streamingCells: readonly { previewMarkdown?: string; outputDetail?: string }[];
  }) => {
    capturedTableProps.push({
      turns: props.turns,
      streamingCells: props.streamingCells,
    });
    return React.createElement(
      'div',
      { 'data-table': '' },
      props.streamingCells.map(cell => cell.outputDetail ?? '').join(''),
    );
  },
}));

const layoutMod = await import('@deepseek-ai/dsh-client-ui-trajectory/src/client/layout.ts');
const navMod = await import('../src/client/navigation-model.ts');
const { TrajectoryView } = await import('../src/client/generated/TrajectoryView.tsx');

const disposals: (() => void)[] = [];
afterEach(() => {
  capturedTableProps.length = 0;
  capturedTimelineTurns.length = 0;
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps finalized and timelineTurns memoized across streaming token deltas and idle 2s run polls', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

  const deriveSpy = vi.spyOn(layoutMod, 'deriveTrajectoryLayout');
  const coordSpy = vi.spyOn(navMod, 'coordinateLayout');

  // Populate 60 eventNodes (> HISTORY_PAGE_NODES = 50) without initialRunId so
  // historyStartIndex > 0 is exercised on every streaming token delta.
  const eventNodes = [
    {
      kind: 'user',
      seq: 1,
      time: 1000,
      turn: 1,
      content: [{ type: 'text', text: 'hello' }],
    },
    ...Array.from({ length: 59 }, (_, idx) => ({
      kind: 'assistant',
      seq: idx + 2,
      time: 1100 + idx * 10,
      turn: 1,
      step: idx + 1,
      blocks: [{ kind: 'text', text: `settled reply ${idx + 1}` }],
    })),
  ] as unknown as TrajectorySnapshot['eventNodes'];
  const requests = [
    ...Array.from({ length: 59 }, (_, idx) => ({
      purpose: 'assistant',
      startSeq: idx + 2,
      turn: 1,
      step: idx + 1,
      startedAt: 1095 + idx * 10,
      completedAt: 1100 + idx * 10,
      status: 'complete',
    })),
    { purpose: 'assistant', startSeq: 100, turn: 2, step: 1, startedAt: 2000, status: 'running' },
  ] as unknown as TrajectorySnapshot['requests'];
  const runningCalls: TrajectorySnapshot['runningCalls'] = [];
  const eventLocations = new Map() as TrajectorySnapshot['eventLocations'];
  const callSchemas = new Map() as TrajectorySnapshot['callSchemas'];
  const systemPrompts: NonNullable<TrajectorySnapshot['systemPrompts']> = [
    { seq: 1, text: 'system prompt' },
  ];

  let currentSnapshot: TrajectorySnapshot = {
    eventNodes,
    requests,
    runningCalls,
    eventLocations,
    callSchemas,
    systemPrompts,
    partial: {
      turn: 2,
      step: 1,
      timing: { stepStartTime: 2000, firstTokenTime: 2050 },
      blocks: [{ kind: 'text', text: 'Hel' }],
    },
  };

  const sessionSnapshot = { openState: 'open', loadingOlder: false, hasMore: false };
  const initialRun: TrajectoryRun = {
    runId: 'run-1',
    parentSessionId: 's-1',
    sessionId: 'child-1',
    provider: 'fork',
    kind: 'tool',
    delegation: 'foreground',
    state: 'running',
    launchSeq: 2,
    startedAt: 1200,
  };
  const readRuns = vi.fn(async () => [{ ...initialRun }]);
  const t = ((key: string) => key) as never;

  const navigation = {
    readRuns,
    firstSeq: () => 1,
    hasMore: () => false,
    lastSeq: () => 10,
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

  const renderView = () =>
    root.render(
      React.createElement(TrajectoryView as any, {
        sessionId: 's-1',
        navigation,
        useTrajectory: (select: (s: TrajectorySnapshot) => unknown) => select(currentSnapshot),
        useSession: (select: (s: typeof sessionSnapshot) => unknown) => select(sessionSnapshot),
        useDuration: (select: (v: boolean) => unknown) => select(false),
        loadOlder: vi.fn(async () => false),
        loadImage: Object.assign(vi.fn(), { peek: vi.fn() }),
        setActualDuration: vi.fn(),
        viewRequest: null,
        completeViewRequest: vi.fn(),
        renderSlot: () => null,
        t,
      }),
    );

  await React.act(async () => {
    renderView();
  });

  const baselineCoordCalls = coordSpy.mock.calls.length;
  const baselineFullDeriveCalls = deriveSpy.mock.calls.filter(
    call => (call[0]?.nodes?.length ?? 0) > 0,
  ).length;
  const stabilizedTimelineTurns = capturedTimelineTurns.at(-1);
  expect(stabilizedTimelineTurns).toBeDefined();
  expect(container.textContent).toContain('Hel');

  // Stream 8 token deltas where `currentSnapshot` (`inspection`) gets a fresh object identity
  // on every token while finalized arrays (`eventNodes`, `requests`, `runningCalls`, `systemPrompts`) stay stable.
  const chunks = ['Hel', 'Hell', 'Hello', 'Hello,', 'Hello, ', 'Hello, w', 'Hello, wo', 'Hello, world!'];
  for (const text of chunks.slice(1)) {
    currentSnapshot = {
      ...currentSnapshot,
      partial: {
        turn: 2,
        step: 1,
        timing: { stepStartTime: 2000, firstTokenTime: 2050 },
        blocks: [{ kind: 'text', text }],
      },
    };
    await React.act(async () => {
      renderView();
    });
  }

  // Advance across two 2s idle `readRuns` polls returning fresh structurally-identical TrajectoryRun[]
  await React.act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(readRuns).toHaveBeenCalledTimes(3);

  const afterFullDeriveCalls = deriveSpy.mock.calls.filter(
    call => (call[0]?.nodes?.length ?? 0) > 0,
  ).length;
  expect(afterFullDeriveCalls).toBe(baselineFullDeriveCalls);
  expect(coordSpy.mock.calls.length).toBe(baselineCoordCalls);
  expect(capturedTimelineTurns.at(-1)).toBe(stabilizedTimelineTurns);
  expect(capturedTableProps.at(-1)?.turns).toBe(stabilizedTimelineTurns);
  expect(container.textContent).toContain('Hello, world!');
});
