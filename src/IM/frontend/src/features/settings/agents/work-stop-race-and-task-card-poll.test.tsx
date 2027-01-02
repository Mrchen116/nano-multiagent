import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { httpFixture } from "../../../test/http-fixture";
import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../../test/render-router";
import { useAuthStore } from "../../auth/auth-store";
import { useTaskCardNodes, type TaskCardRef, type TaskGraphSummary } from "../../tasks/task-graphs-api";
import { AgentProfilePage } from "./agent-profile-page";
import {
  resetWorkStopReceipts,
  useWorkStopAction,
  WorkOwnerStopControl,
  WorkStopBanner,
} from "./agent-work-controls";
import { TurnStop } from "./agent-work-wait";

vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

function StopHarness({ agentId, agentName, sessionId, turnId, onRefresh, testPrefix = "" }: {
  agentId: string; agentName: string; sessionId: string; turnId: string; onRefresh(): void; testPrefix?: string;
}) {
  const controller = useWorkStopAction({ agentId, isWorking: true, sessionId, turnId, onRefresh });
  return (
    <div data-testid={`${testPrefix}harness-${agentId}`}>
      <WorkOwnerStopControl agentName={agentName} controller={controller} />
      <WorkStopBanner
        stopState={controller.stopState}
        stopBannerText={controller.stopBannerText}
        onCheckPending={() => void controller.checkPendingStopResult()}
        testId={`${testPrefix}stop-status`}
      />
    </div>
  );
}

describe("R3-09: Work stop state isolation and out-of-order receipt guard", () => {
  beforeEach(() => {
    setLanguage("zh");
    resetWorkStopReceipts();
    useAuthStore.getState().setSession({ access_token: TEST_ACCESS_TOKEN, user: TEST_AUTH_USER });
  });

  afterEach(() => {
    resetWorkStopReceipts();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useAuthStore.getState().clear();
  });

  it("isolates late pending response for Agent A after switching to Agent B and lets returning to A check A's op", async () => {
    const pendingFirstCancel = deferred<Response>();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url: String(input), body });
      return calls.length === 1 ? pendingFirstCancel.promise : jsonResponse({ status: "stopped" });
    }));

    const onRefreshA = vi.fn();
    const onRefreshB = vi.fn();
    const { rerender } = render(
      <StopHarness agentId="agent-a" agentName="Agent A" sessionId="sess-a" turnId="turn-a" onRefresh={onRefreshA} />,
    );
    fireEvent.click(screen.getByTestId("full-work-stop-btn"));
    fireEvent.click(await screen.findByTestId("full-work-confirm-stop"));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.url).toContain("/im/v1/agents/agent-a/work/cancel");
    const opIdA = String(calls[0]!.body.operation_id);
    expect(screen.getByTestId("stop-status")).toHaveTextContent("正在停止本轮执行");

    // Switch to Agent B while Agent A's cancel is still in flight.
    rerender(
      <StopHarness agentId="agent-b" agentName="Agent B" sessionId="sess-b" turnId="turn-b" onRefresh={onRefreshB} />,
    );
    expect(screen.queryByTestId("stop-status")).not.toBeInTheDocument();

    // Agent A's late response arrives with "pending" while user is viewing Agent B.
    await act(async () => {
      pendingFirstCancel.resolve(jsonResponse({ status: "pending" }));
      await Promise.resolve();
    });
    expect(screen.queryByTestId("stop-status")).not.toBeInTheDocument();
    expect(onRefreshB).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url.includes("agent-b"))).toBe(false);

    // Returning to Agent A restores Agent A's pending receipt and checks Agent A's op on Agent A's endpoint.
    rerender(
      <StopHarness agentId="agent-a" agentName="Agent A" sessionId="sess-a" turnId="turn-a" onRefresh={onRefreshA} />,
    );
    expect(await screen.findByTestId("stop-status")).toHaveTextContent("停止结果待确认");
    fireEvent.click(screen.getByRole("button", { name: "查询结果" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.url).toContain("/im/v1/agents/agent-a/work/cancel");
    expect(calls[1]!.body.operation_id).toBe(opIdA);
    expect(await screen.findByTestId("stop-status")).toHaveTextContent("本轮已停止");
    expect(onRefreshA).toHaveBeenCalledTimes(1);
    expect(onRefreshB).not.toHaveBeenCalled();
  });

  it("drops a stale older response on Agent A when a newer stop operation has started", async () => {
    const firstOp = deferred<Response>();
    const slowCheck = deferred<Response>();
    const fastNewOp = deferred<Response>();
    let seqCall = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      seqCall += 1;
      if (seqCall === 1) return firstOp.promise;
      return seqCall === 2 ? slowCheck.promise : fastNewOp.promise;
    }));

    const onRefresh = vi.fn();
    render(
      <>
        <StopHarness agentId="agent-a" agentName="Agent A" sessionId="s1" turnId="t1" onRefresh={onRefresh} testPrefix="v1-" />
        <StopHarness agentId="agent-a" agentName="Agent A" sessionId="s1" turnId="t2" onRefresh={onRefresh} testPrefix="v2-" />
      </>,
    );
    fireEvent.click(screen.getAllByTestId("full-work-stop-btn")[0]!);
    fireEvent.click(await screen.findByTestId("full-work-confirm-stop"));
    await waitFor(() => expect(seqCall).toBe(1));
    await act(async () => {
      firstOp.resolve(jsonResponse({ status: "pending" }));
      await Promise.resolve();
    });
    expect(await screen.findByTestId("v1-stop-status")).toHaveTextContent("停止结果待确认");
    onRefresh.mockClear();

    // Open confirm on view 2 before firing older pending check on view 1, then confirm newer op while check is in flight.
    fireEvent.click(screen.getAllByTestId("full-work-stop-btn")[1]!);
    const confirmBtn = await screen.findByTestId("full-work-confirm-stop");
    fireEvent.click(screen.getAllByRole("button", { name: "查询结果" })[0]!);
    await waitFor(() => expect(seqCall).toBe(2));
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(seqCall).toBe(3));

    await act(async () => {
      fastNewOp.resolve(jsonResponse({ status: "stopped" }));
      await Promise.resolve();
    });
    expect(await screen.findByTestId("v1-stop-status")).toHaveTextContent("本轮已停止");
    const refreshesAfterNewOp = onRefresh.mock.calls.length;

    // Older op resolves later with 403 -> must not overwrite newer state or trigger refresh.
    await act(async () => {
      slowCheck.resolve(jsonResponse({ detail: "forbidden" }, 403));
      await Promise.resolve();
    });
    expect(screen.getByTestId("v1-stop-status")).toHaveTextContent("本轮已停止");
    expect(onRefresh.mock.calls.length).toBe(refreshesAfterNewOp);
  });

  it("remounts AgentWorkPanel on direct Work-to-Work switch in AgentProfilePage and guards unmounted TurnStop", async () => {
    const cancelA = deferred<Response>();
    const stopCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const contacts = [
      { user_id: "u-a", kind: "agent", agent_id: "agent-a", owner_id: TEST_AUTH_USER.owner_id, display_name: "Alpha", node_name: "Node1", status: "online", work_mode: "global" },
      { user_id: "u-b", kind: "agent", agent_id: "agent-b", owner_id: TEST_AUTH_USER.owner_id, display_name: "Beta", node_name: "Node1", status: "online", work_mode: "global" },
    ];
    const workViewFor = (id: string) => ({
      root_agent_id: id, main_session_id: `sess-${id}`, revision: 1, node_connection_state: "online",
      main_execution: "running", record_sync_state: "current", latest_main_usage: null, other_executions: [],
      turns: [{ session_id: `sess-${id}`, turn_id: `turn-${id}`, seq: 1, status: "running", usage: null, next_items_cursor: null, items: [] }],
      next_cursor: null,
    });
    vi.stubGlobal("fetch", httpFixture(async (url, init) => {
      if (url.includes("/contacts?")) return jsonResponse({ items: contacts, next_cursor: null });
      if (url.endsWith("/conversations")) return jsonResponse({ items: [] });
      if (url.includes("/agents/agent-a/work/cancel") && init?.method === "POST") {
        stopCalls.push({ url, body: JSON.parse(String(init.body)) });
        return stopCalls.length === 1 ? cancelA.promise : jsonResponse({ status: "stopped" });
      }
      if (url.includes("/agents/agent-b/work/cancel") && init?.method === "POST") {
        stopCalls.push({ url, body: JSON.parse(String(init.body)) });
        return jsonResponse({ status: "stopped" });
      }
      if (url.includes("/agents/agent-a/work?")) return jsonResponse(workViewFor("agent-a"));
      if (url.includes("/agents/agent-b/work?")) return jsonResponse(workViewFor("agent-b"));
      if (url.endsWith("/lifecycle")) return jsonResponse({ desired: "enabled", observed: "enabled", revision: 1, applied_revision: 1 });
      if (url.endsWith("/deletion")) return jsonResponse({ eligible: true, revision: 1, profile_version: 1 });
      return jsonResponse({});
    }));

    const router = createMemoryRouter(
      [{ path: "/settings/agents/:agentId", element: <AgentProfilePage /> }],
      { initialEntries: ["/settings/agents/agent-a?view=work"] },
    );
    render(withDataRouter(createTestQueryClient(), router));

    fireEvent.click(await screen.findByTestId("full-work-stop-btn"));
    fireEvent.click(await screen.findByTestId("full-work-confirm-stop"));
    await waitFor(() => expect(stopCalls).toHaveLength(1));

    await act(async () => { await router.navigate("/settings/agents/agent-b?view=work"); });
    expect(await screen.findByRole("heading", { name: "Beta" })).toBeVisible();
    expect(screen.queryByTestId("full-work-stop-status")).not.toBeInTheDocument();

    await act(async () => {
      cancelA.resolve(jsonResponse({ status: "pending" }));
      await Promise.resolve();
    });
    expect(screen.queryByTestId("full-work-stop-status")).not.toBeInTheDocument();

    await act(async () => { await router.navigate("/settings/agents/agent-a?view=work"); });
    expect(await screen.findByTestId("full-work-stop-status")).toHaveTextContent("停止结果待确认");
    fireEvent.click(screen.getByRole("button", { name: "查询结果" }));
    await waitFor(() => expect(stopCalls).toHaveLength(2));
    expect(stopCalls[1]!.url).toContain("/agents/agent-a/work/cancel");
    expect(stopCalls[1]!.body.operation_id).toBe(stopCalls[0]!.body.operation_id);

    // TurnStop unmount guard: resolving after unmount must not invoke refresh().
    const lateTurnStop = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(async () => lateTurnStop.promise));
    const refreshTurnStop = vi.fn();
    const turnStopView = render(
      <TurnStop
        target={{ session_id: "s1", turn_id: "t1", native_turn: 1, segment_id: "seg-1", node_epoch: 1 }}
        agentId="agent-a" name="Alpha" stoppedInHistory={false} close={vi.fn()} refresh={refreshTurnStop}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "确认停止" }));
    turnStopView.unmount();
    await act(async () => {
      lateTurnStop.resolve(jsonResponse({ status: "stopped" }));
      await Promise.resolve();
    });
    expect(refreshTurnStop).not.toHaveBeenCalled();
  });
});

describe("R3-10: Offscreen unavailable task cards do not poll every 3s", () => {
  beforeEach(() => {
    setLanguage("zh");
    useAuthStore.getState().setSession({ access_token: TEST_ACCESS_TOKEN, user: TEST_AUTH_USER });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
  });

  function TaskCardsObserver({ refs, nearby }: { refs: TaskCardRef[]; nearby: boolean }) {
    return <div data-testid="card-count">{useTaskCardNodes(refs, nearby).length}</div>;
  }

  it("stops 3s polling for 100 offscreen unavailable cards, keeps active offscreen card polling, and resumes when nearby", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const nodeRequests: string[] = [];
    const activeCard: TaskGraphSummary = {
      graph_id: "tg-active", root_node_id: "root", node_id: "n-active", revision: 1,
      updated_at: "2026-12-01T00:00:00Z", updated_by: "pa-1", relative_url: "/tasks/tg-active",
      title: "Active task", mode: "none", status: "doing", can_edit: true,
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/im/v1/task-graphs/nodes")) {
        nodeRequests.push(url);
        const refsParam = new URL(url, "http://localhost").searchParams.get("refs") ?? "";
        return jsonResponse({ items: refsParam.includes("tg-active:n-active") ? [activeCard] : [] });
      }
      return jsonResponse({});
    }));

    const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const unavailableRefs: TaskCardRef[] = Array.from({ length: 100 }, (_, i) => ({
      graph_id: `tg-gone-${i}`, node_id: `n-${i}`,
    }));
    const activeRef: TaskCardRef = { graph_id: "tg-active", node_id: "n-active" };
    const client = createTestQueryClient({ queries: { gcTime: 60_000 } });

    // 1. Mount 100 unavailable cards initially nearby -> loads once (2 batches of 50), all resolve to null.
    const view = render(
      <QueryClientProvider client={client}><TaskCardsObserver refs={unavailableRefs} nearby={true} /></QueryClientProvider>,
    );
    await flush();
    expect(nodeRequests).toHaveLength(2);
    expect(client.getQueryState(["task-graphs", TEST_AUTH_USER.id, "nodes", "tg-gone-99", "n-99"])?.data).toBeNull();

    // 2. Scroll all 100 unavailable cards offscreen -> advance 9s (3 ticks) -> 0 additional requests.
    view.rerender(
      <QueryClientProvider client={client}><TaskCardsObserver refs={unavailableRefs} nearby={false} /></QueryClientProvider>,
    );
    const countBeforePoll = nodeRequests.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    await flush();
    expect(nodeRequests).toHaveLength(countBeforePoll);

    // 3. Prime an active non-terminal card, move all offscreen -> only the active card polls.
    view.rerender(
      <QueryClientProvider client={client}><TaskCardsObserver refs={[activeRef]} nearby={true} /></QueryClientProvider>,
    );
    await flush();
    expect(client.getQueryData(["task-graphs", TEST_AUTH_USER.id, "nodes", "tg-active", "n-active"])).toMatchObject({ status: "doing" });
    view.rerender(
      <QueryClientProvider client={client}><TaskCardsObserver refs={[...unavailableRefs, activeRef]} nearby={false} /></QueryClientProvider>,
    );
    const countBeforeMixedPoll = nodeRequests.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    await flush();
    const polledUrls = nodeRequests.slice(countBeforeMixedPoll);
    expect(polledUrls).toHaveLength(1);
    expect(new URL(polledUrls[0]!, "http://localhost").searchParams.get("refs")).toBe("tg-active:n-active");

    // 4. Scroll an unavailable card back into view (nearby = true) -> resumes fetching immediately.
    const countBeforeResume = nodeRequests.length;
    view.rerender(
      <QueryClientProvider client={client}><TaskCardsObserver refs={[unavailableRefs[0]!]} nearby={true} /></QueryClientProvider>,
    );
    await flush();
    expect(nodeRequests.length).toBeGreaterThan(countBeforeResume);
    expect(new URL(nodeRequests.at(-1)!, "http://localhost").searchParams.get("refs")).toBe("tg-gone-0:n-0");
  });

  it("drops in-flight and pending work-stop receipts across SPA logout and re-login without clobbering new session stop", async () => {
    const req1 = deferred<Response>();
    const req2 = deferred<Response>();
    let callCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/im/v1/agents/agent-a/work/cancel")) {
        callCount += 1;
        return callCount === 1 ? req1.promise : req2.promise;
      }
      return jsonResponse({});
    }));
    const onRefresh = vi.fn();
    render(
      <StopHarness agentId="agent-a" agentName="Agent A" sessionId="sess-a" turnId="turn-a" onRefresh={onRefresh} />,
    );

    fireEvent.click(screen.getByTestId("full-work-stop-btn"));
    fireEvent.click(await screen.findByTestId("full-work-confirm-stop"));
    await waitFor(() => expect(screen.getByTestId("stop-status")).toHaveTextContent("正在停止本轮执行"));

    // Simulate SPA logout -> re-login as the same user (authStore.revision advances).
    act(() => {
      useAuthStore.getState().clear();
      resetWorkStopReceipts();
      useAuthStore.getState().setSession({ access_token: "token-2", user: TEST_AUTH_USER }, true);
    });
    expect(screen.queryByTestId("stop-status")).not.toBeInTheDocument();

    // Start Stop #2 in the new session before pre-logout Stop #1 settles.
    fireEvent.click(screen.getByTestId("full-work-stop-btn"));
    fireEvent.click(await screen.findByTestId("full-work-confirm-stop"));
    await waitFor(() => expect(callCount).toBe(2));

    // Pre-logout Stop #1 arrives late -> must NOT wipe Stop #2 or call onRefresh.
    await act(async () => {
      req1.resolve(jsonResponse({ status: "pending", operation_id: "op-old" }));
      await req1.promise;
    });
    expect(screen.getByTestId("stop-status")).toHaveTextContent("正在停止本轮执行");
    expect(onRefresh).not.toHaveBeenCalled();

    // New session Stop #2 settles cleanly.
    await act(async () => {
      req2.resolve(jsonResponse({ status: "stopped" }));
      await req2.promise;
    });
    expect(screen.getByTestId("stop-status")).toHaveTextContent("本轮已停止");
    expect(onRefresh).toHaveBeenCalledTimes(1);
    resetWorkStopReceipts();
  });
});
