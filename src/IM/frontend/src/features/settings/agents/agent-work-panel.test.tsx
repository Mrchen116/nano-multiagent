import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { workerRuntimes } from '@nano/product-contracts/worker-runtimes';
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { AgentWorkPanel } from "./agent-work-panel";
import { workerRuntimeNames, type WorkFocus, type WorkView } from "./agent-work-api";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), subscribe: vi.fn() }));
vi.mock("../../auth/auth-fetch", () => ({ authFetch: mocks.fetch }));
vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: mocks.subscribe }));
vi.mock('./agent-trajectory', () => ({AgentTrajectory: () => <p>Native trajectory</p>}));
let view: WorkView;
let focus: WorkFocus | null;
const observed = new Map<Element, IntersectionObserverCallback>();
const earlierPage = (container: ParentNode = document) => container.querySelector<HTMLElement>(".im-work-page-end")!;
const reachEarlierPage = (marker = earlierPage(), visible = true) => {
  const callback = observed.get(marker)!;
  act(() => callback([{isIntersecting: visible}] as IntersectionObserverEntry[], {} as IntersectionObserver));
};
const focusPath = (url: string) => url.includes("/work/focus?");
const reply = (turn = view.turns[0], newer_turn_id: string | null = null): WorkFocus => ({turn, newer_turn_id});
function ChatTarget() { const location = useLocation(); const navigate = useNavigate(); return <div><p>Real chat route</p><button onClick={() => navigate(location.state.workReturnUrl)}>Return to work</button></div>; }
function renderWork(entry = "/settings/agents/global?view=work", options?: { canManage?: boolean }) {
  const client = createTestQueryClient();
  const router = createMemoryRouter([{ path: "/settings/agents/global", element: <div className="im-agent-panel"><AgentWorkPanel agentId="global" agentName="研发助手" canManage={options?.canManage} /></div> }, { path: "/chat/:id", element: <ChatTarget /> }, { path: "/tasks/:id", element: <p>Task graph route</p> }], { initialEntries: [entry] });
  return { ...render(withDataRouter(client, router)), router };
}
beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { observed.set(target, this.callback); }
    disconnect() {
      for (const [target, callback] of observed) {
        if (callback === this.callback) observed.delete(target);
      }
    }
  });
  Object.defineProperty(window, "matchMedia", {configurable:true, value: vi.fn(() => ({matches:false}))});
  setLanguage("zh");
  sessionStorage.clear(); mocks.subscribe.mockReset(); mocks.subscribe.mockReturnValue(() => {}); mocks.fetch.mockReset();
  focus = null;
  view = { root_agent_id: "global", main_session_id: "main", revision: 1, node_connection_state: "online", main_execution: "running", latest_main_usage: null, other_executions: [], next_cursor: null, turns: [{ session_id: "main", turn_id: "turn", seq: 1, status: "running", origin: "user", trigger: { kind: "inbox" }, model_id: "fixture", usage: null, next_items_cursor: null, items: [{ item_id: "tool:read", seq: 1, kind: "tool", payload: { id: "read", name: "inbox", status: "running", input: { action: "read", target: "group-a" }, detail: { action: "read", target: "group-a" } } }] }] };
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []} : focusPath(url) ? {focus} : view), { status: 200 }));
});

afterEach(() => { vi.unstubAllGlobals(); observed.clear(); });

describe("Agent work view", () => {
  it("opens and scrolls to the reply's recorded wake, including a different reply in the same Agent", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const items = view.turns[0].items;
    const newer = {...view.turns[0], seq: 21, turn_id: 'new-turn', items: [], items_deferred: true};
    const older = {...newer, seq: 13, turn_id: 'old-turn'};
    view = {...view, turns: [newer], next_cursor: 'new-turn'};
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === '/im/v1/conversations' ? {items: []}
        : url.includes('/items?') ? {items, next_cursor: null}
        : focusPath(url) ? {focus: url.includes('message_id=older') ? reply(older, 'new-turn') : reply(newer)}
        : view
    )));
    sessionStorage.setItem('agent-work:global', JSON.stringify({selected: 'stale-child', expanded: {}, scroll: 999}));
    const {router} = renderWork('/settings/agents/global?view=work&message_id=older');
    await waitFor(() => expect(document.getElementById('work-turn-main-old-turn')).toHaveAttribute('open'));
    expect(document.getElementById('work-turn-main-new-turn')).toBeInTheDocument();
    expect(document.getElementById('work-turn-main-new-turn')).not.toHaveAttribute('open');
    expect(screen.queryByText('中间轮次尚未加载')).not.toBeInTheDocument();
    expect(document.getElementById('work-turn-main-old-turn')?.nextElementSibling).toBe(earlierPage());
    expect(await screen.findByRole('button', {name: /inbox/})).toBeVisible();
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(screen.queryByRole('button', {name: '关闭子轨迹'})).not.toBeInTheDocument();
    await act(() => router.navigate('/settings/agents/global?view=work&message_id=newer'));
    await waitFor(() => expect(document.getElementById('work-turn-main-new-turn')).toHaveAttribute('open'));
    await act(() => router.navigate('/settings/agents/global?view=work&message_id=older'));
    await waitFor(() => expect(document.getElementById('work-turn-main-old-turn')).toHaveAttribute('open'));
    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes('/turns/old-turn/items?'))).toBe(true);
  });

  it('jumps to old replies while keeping the ordinary pages and their next cursor', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const turn = (id: number) => ({...view.turns[0], turn_id: String(id), seq: id * 5, items: [], items_deferred: true});
    const requested: Array<string | null> = [];
    mocks.fetch.mockImplementation(async (url: string) => {
      const params = new URL(url, 'http://nano.test').searchParams;
      if (url === '/im/v1/conversations') return new Response(JSON.stringify({items: []}));
      if (url.includes('/items?')) return new Response(JSON.stringify({items: [{item_id: 'body', seq: 1, kind: 'message', payload: {text: 'Saved body'}}], next_cursor: null}));
      if (focusPath(url)) {
        const id = params.get('message_id') === 'A' ? 7 : 3;
        return new Response(JSON.stringify({focus: reply(turn(id), String(id + 1))}));
      }
      const before = params.get('before_turn');
      requested.push(before);
      const newest = before ? Number(before) - 1 : 12;
      return new Response(JSON.stringify({...view, turns: [turn(newest), turn(newest - 1)], next_cursor: newest > 2 ? String(newest - 1) : null}));
    });
    const {router} = renderWork('/settings/agents/global?view=work&message_id=A');
    const card = (id: number) => document.getElementById(`work-turn-main-${id}`);
    const earlier = () => earlierPage();
    const gaps = () => screen.queryAllByText('中间轮次尚未加载');
    await waitFor(() => expect(card(7)).toHaveAttribute('open'));
    expect(requested).toEqual([null]);
    expect(card(11)?.nextElementSibling).toBe(earlier());
    reachEarlierPage(earlier());
    await waitFor(() => expect(card(9)).toBeInTheDocument());
    expect(requested).toEqual([null, '11']);
    expect(gaps()).toHaveLength(1); // The one missing turn is 8, even though sequence positions are sparse.
    expect(earlier().nextElementSibling).toBe(gaps()[0]);

    await act(() => router.navigate('/settings/agents/global?view=work&message_id=B'));
    await waitFor(() => expect(card(3)).toHaveAttribute('open'));
    expect(card(7)).toBeInTheDocument();
    expect(card(9)).toBeInTheDocument();
    expect(gaps()).toHaveLength(2);
    await act(() => router.navigate('/settings/agents/global?view=work&message_id=A'));
    await waitFor(() => expect(card(7)).toHaveAttribute('open'));
    expect(requested).toEqual([null, '11']);

    reachEarlierPage(earlier());
    await waitFor(() => expect(card(8)).toBeInTheDocument());
    expect(gaps()).toHaveLength(1);
    expect(card(7)?.nextElementSibling).toBe(earlier());
    reachEarlierPage(earlier());
    await waitFor(() => expect(card(5)).toBeInTheDocument());
    reachEarlierPage(earlier());
    await waitFor(() => expect(card(4)).toBeInTheDocument());
    expect(gaps()).toHaveLength(0);
    expect(requested).toEqual([null, '11', '9', '7', '5']);
    expect(document.querySelectorAll('#work-turn-main-3')).toHaveLength(1);
    reachEarlierPage(earlier());
    await waitFor(() => expect(card(1)).toBeInTheDocument());
    expect(requested.at(-1)).toBe('3');
  });

  it.each([3, 4])('uses the current page boundary when a once-newest cached anchor falls behind turn %s', async (latest) => {
    Element.prototype.scrollIntoView = vi.fn();
    const turn = (id: number) => ({...view.turns[0], turn_id: String(id), seq: id * 5});
    view = {...view, turns: [turn(1)]};
    focus = reply(turn(1));
    const {router} = renderWork('/settings/agents/global?view=work&message_id=A');
    const card = (id: number) => document.getElementById(`work-turn-main-${id}`);
    await waitFor(() => expect(card(1)).toHaveAttribute('open'));
    await act(() => router.navigate('/settings/agents/global?view=work'));
    view = {...view, turns: [turn(latest), turn(latest - 1)], next_cursor: String(latest - 1), next_turn_id: String(latest - 2)};
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: 'agent.work.updated', payload: {agent_id: 'global'}}));
    await waitFor(() => expect(card(latest)).toBeInTheDocument());

    expect(card(latest - 1)).toBeInTheDocument();
    expect(card(1)).toHaveAttribute('open');
    expect(mocks.fetch.mock.calls.filter(([url]) => focusPath(String(url)))).toHaveLength(1);
    const earlier = earlierPage();
    const gap = screen.queryByText('中间轮次尚未加载');
    if (latest === 3) {
      expect(gap).not.toBeInTheDocument();
      expect(earlier.previousElementSibling).toBe(card(1));
    } else {
      expect(earlier.previousElementSibling).toBe(card(3));
      expect(earlier.nextElementSibling).toBe(gap);
      expect(card(1)?.previousElementSibling).toBe(gap);
    }
  });

  it('places ordinary pagination in the historical execution on a narrow screen', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(window.matchMedia).mockReturnValue({matches: true} as MediaQueryList);
    const turn = (id: number) => ({...view.turns[0], session_id: 'retired', turn_id: String(id), seq: id * 5, items: []});
    view = {...view, other_executions: [{session_id: 'retired', scope: 'global_main'}]};
    mocks.fetch.mockImplementation(async (url: string) => {
      const data = url === '/im/v1/conversations' ? {items: []}
        : focusPath(url) ? {focus: reply(turn(1), '2')}
        : url.includes('before_turn=3') ? {turns: [turn(2), turn(1)], next_cursor: null}
        : url.includes('/sessions/retired/turns?') ? {turns: [turn(4), turn(3)], next_cursor: '3'}
        : view;
      return new Response(JSON.stringify(data));
    });
    renderWork('/settings/agents/global?view=work&message_id=old-reply');
    await waitFor(() => expect(document.getElementById('work-turn-retired-1')).toHaveAttribute('open'));
    expect(document.getElementById('work-turn-main-turn')).toBeInTheDocument();
    const child = screen.getByRole('button', {name: '关闭子轨迹'}).closest('aside')!;
    const gap = await within(child).findByText('中间轮次尚未加载');
    const earlier = earlierPage(child);
    expect(earlier.nextElementSibling).toBe(gap);
    reachEarlierPage(earlier);
    await waitFor(() => expect(document.getElementById('work-turn-retired-2')).toBeInTheDocument());
    expect(within(child).queryByText('中间轮次尚未加载')).not.toBeInTheDocument();
  });

  it('retains manual folding and reading position across native-view switches after applying a reply anchor', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    focus = reply();
    const {container} = renderWork('/settings/agents/global?view=work&message_id=reply');
    const scroller = container.querySelector<HTMLElement>('.im-agent-panel')!;
    scroller.scrollTo = vi.fn((options?: ScrollToOptions | number) => {if (typeof options === 'object') scroller.scrollTop = options.top ?? 0;});
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText('Inbox 唤醒'));
    expect(screen.getByText('Inbox 唤醒').closest('details')).not.toHaveAttribute('open');
    scroller.scrollTop = 320;
    fireEvent.click(screen.getByRole("button", {name:"原生轨迹"}));
    expect(await screen.findByText('Native trajectory')).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name:"工作记录"}));
    await waitFor(() => expect(scroller.scrollTop).toBe(320));
    expect(screen.getByText('Inbox 唤醒').closest('details')).not.toHaveAttribute('open');
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('waits for the deferred body before scrolling and does not pull readers back on refresh', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    let finishItems!: (response: Response) => void;
    const body = new Promise<Response>(resolve => {finishItems = resolve;});
    view = {...view, turns: [{...view.turns[0], items: [], items_deferred: true}]};
    focus = reply();
    mocks.fetch.mockImplementation(async (url: string) => url.includes('/items?') ? body.then(response => response.clone()) : new Response(JSON.stringify(url === '/im/v1/conversations' ? {items: []} : focusPath(url) ? {focus} : view)));
    renderWork('/settings/agents/global?view=work&message_id=reply');
    await waitFor(() => expect(screen.getByText('Inbox 唤醒').closest('details')).toHaveAttribute('open'));
    expect(scroll).not.toHaveBeenCalled();
    finishItems(new Response(JSON.stringify({items: [{item_id: 'body', seq: 1, kind: 'message', payload: {text: 'Actual deferred body'}}], next_cursor: null})));
    expect(await screen.findByText('Actual deferred body')).toBeVisible();
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText('Inbox 唤醒'));
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: 'agent.work.updated', payload: {agent_id: 'global'}}));
    await waitFor(() => expect(mocks.fetch.mock.calls.filter(([url]) => String(url).includes('?view=summary')).length).toBeGreaterThan(1));
    expect(screen.getByText('Inbox 唤醒').closest('details')).not.toHaveAttribute('open');
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("does not guess a wake for an unavailable reply and can retry after sync", async () => {
    const {router} = renderWork('/settings/agents/global?view=work&message_id=missing');
    expect(await screen.findByText('该回复的工作记录尚未同步或不可用。')).toBeVisible();
    expect(screen.getByText('Inbox 唤醒').closest('details')).not.toHaveAttribute('open');
    focus = reply();
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: 'agent.work.updated', payload: {agent_id: 'global'}}));
    await waitFor(() => expect(screen.getByText('Inbox 唤醒').closest('details')).toHaveAttribute('open'));
    fireEvent.click(screen.getByRole('button', {name: '查看最新轮次'}));
    await waitFor(() => expect(router.state.location.search).toBe('?view=work'));
  });
  it('drops the cached anchor when a refresh denies access', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    let denied = false;
    focus = reply({...view.turns[0], turn_id: 'old', seq: 0}, 'turn');
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === '/im/v1/conversations' ? {items: []} : focusPath(url) ? {focus} : view
    ), {status: denied && focusPath(url) ? 403 : 200}));
    renderWork('/settings/agents/global?view=work&message_id=old');
    await waitFor(() => expect(document.getElementById('work-turn-main-old')).toHaveAttribute('open'));
    denied = true;
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: 'agent.work.updated', payload: {agent_id: 'global'}}));
    expect(await screen.findByText('该回复的工作记录尚未同步或不可用。')).toBeVisible();
    expect(document.getElementById('work-turn-main-old')).not.toBeInTheDocument();
    expect(document.getElementById('work-turn-main-turn')).toBeInTheDocument();
  });

  it("loads a deferred turn only when opened and retains its complete tool details", async () => {
    const items = view.turns[0].items;
    view = {...view, turns: [{...view.turns[0], items: [], items_deferred: true, tool_count: 1}]};
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []} : url.includes('/items?') ? {items, next_cursor: null} : view), {status: 200}));
    renderWork();
    await screen.findByText("Inbox 唤醒");
    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes('/items?'))).toBe(false);
    fireEvent.click(screen.getByText("Inbox 唤醒"));
    expect(await screen.findByRole("button", {name: /inbox/})).toBeVisible();
    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes('/items?after_seq=0'))).toBe(true);
  });
  it("opens a task link from Agent prose within the current application", async () => {
    view = { ...view, turns: [{ ...view.turns[0], items: [{ item_id: "graph-reply", seq: 1, kind: "assistant_message", payload: { content: `[Saved task](${window.location.origin}/tasks/tg_one?scope=root&node=A)` } }] }] };
    const { router } = renderWork();
    fireEvent.click(await screen.findByText("Inbox 唤醒"));
    fireEvent.click(screen.getByRole("link", { name: "Saved task" }));
    expect(await screen.findByText("Task graph route")).toBeVisible();
    expect(router.state.location.search).toBe("?scope=root&node=A");
  });

  it("distinguishes child execution from receiving a background result", async () => {
    view = { ...view, turns: [
      { ...view.turns[0], turn_id: "child-execution", description: "Explain the joke", scope: "subagent", origin: "background_task", trigger: undefined, items: [] },
      { ...view.turns[0], turn_id: "child-return", scope: "subagent", origin: "background_task", trigger: undefined, items: [{ item_id: "return", seq: 2, kind: "background_return", payload: { task_type: "agent", result: "Nested child result" } }] }
    ] };
    renderWork();
    expect(await screen.findByText("Explain the joke")).toBeVisible();
    expect(screen.getByText("收到子 Agent 结果")).toBeVisible();
    expect(screen.queryByText("收到后台结果")).not.toBeInTheDocument();
  });

  it("keeps background result titles when the summary defers their items", async () => {
    view = {...view, turns: [{...view.turns[0], scope: 'subagent', origin: 'background_task', trigger: undefined, items: [], items_deferred: true, has_background_returns: true, background_task_type: 'bash'}]};
    renderWork();
    expect(await screen.findByText('收到后台 Bash 结果')).toBeVisible();
  });

  it("updates the same tool row from durable refresh and retains expansion after real Chat navigation", async () => {
    const { router } = renderWork();
    fireEvent.click(await screen.findByText("Inbox 唤醒"));
    fireEvent.click(await screen.findByRole("button", { name: /inbox/ }));
    expect(screen.queryByText("没有匹配记录")).not.toBeInTheDocument();
    view = { ...view, revision: 2, turns: [{ ...view.turns[0], items: [{ ...view.turns[0].items[0], payload: { ...view.turns[0].items[0].payload, status: "completed", detail: { action: "read", target: "group-a", has_more: false, messages: [{ message_id: "m-a", sender: { name: "Alice" }, content: [{ type: "text", text: "Actual message" }], source: { conversation_id: "group-a" } } ] } } }] }] };
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({ eventType: "agent.work.updated", payload: { agent_id: "global", revision: 2 } }));
    expect(await screen.findByText("Actual message")).toBeInTheDocument();
    expect(screen.getAllByTestId("process-item")).toHaveLength(1);
    fireEvent.click(screen.getByRole("link", { name: "原消息" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/group-a"));
    expect(router.state.location.search).toBe("?message_id=m-a&work_source=1");
    fireEvent.click(screen.getByRole("button", { name: "Return to work" }));
    expect(await screen.findByText("Actual message")).toBeVisible();
  });

  it("shows actual background results and opens only the linked child session", async () => {
    view = { ...view, other_executions: [{ session_id: "child-session", scope: "subagent", parent_session_id: "main", child_agent_id: "researcher", description: "Research child" }], turns: [{ ...view.turns[0], items: [{ item_id: "message:result", seq: 2, kind: "assistant_message", payload: { content: "Parent response", background_returns: [{ task_id: "task-a", task_type: "agent", agent_id: "researcher", status: "completed", description: "Research child", result: "Actual child result" }] } }] }] };
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []} : url.includes("/sessions/") ? { turns: [], next_cursor: null } : view), { status: 200 }));
    renderWork();
    fireEvent.click(await screen.findByText("Inbox 唤醒"));
    expect(screen.getByRole("button", { name: "查看关联执行 · Research child" })).toBeVisible();
    fireEvent.click(screen.getByTestId("process-background-return-toggle"));
    expect(screen.getByText("Actual child result")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看关联执行 · Research child" }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith("/im/v1/agents/global/work/sessions/child-session/turns?view=summary", expect.objectContaining({signal: expect.any(AbortSignal)})));
    expect(screen.getByRole("button", { name: "关闭子轨迹" })).toBeVisible();
  });

  it("keeps readable background returns accessible while their contents are collapsed", async () => {
    const turn = {...view.turns[0], items: [{item_id: "returns", seq: 1, kind: "injection_consumed", payload: {
      background_returns: ["known", "empty"].map(id => ({task_type: "agent", status: "completed", child_session_id: id, description: id})),
    }}]};
    view = {...view, catalog: "separate", timeline: "combined", turns: [turn]};
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url.includes("/sessions/known/turns?") ? {turns: [turn],next_cursor:null} : url.includes("/sessions/empty/turns?") ? {turns: view.execution_links_revision ? [turn] : [],next_cursor:null}
      : url === "/im/v1/conversations" ? {items: []} : view
    )));
    renderWork();
    const known = (await screen.findByRole("button", {name: /后台结果.*known/})).closest("li")!;
    const empty = screen.getByRole("button", {name: /后台结果.*empty/}).closest("li")!;
    expect(await within(known).findByRole("button", {name: "查看关联执行"})).toBeVisible();
    expect(within(empty).queryByRole("button", {name: "查看关联执行"})).toBeNull();
    expect(within(known).getByTestId("process-background-return-toggle")).toHaveAttribute("aria-expanded", "false");
    view = {...view, execution_links_revision: 3, revision: 3};
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: "agent.work.updated", payload: {agent_id: "global"}}));
    expect(await within(empty).findByRole("button", {name: "查看关联执行"})).toBeVisible();
    expect(within(empty).getByTestId("process-background-return-toggle")).toHaveAttribute("aria-expanded", "false");
  });

  it("opens each consecutive return and agent message from its own message card", async () => {
    const sources = ["child-a", "child-b", "child-a"];
    view = { ...view, other_executions: [
      { session_id: "child-a", scope: "subagent", description: "Research" },
      { session_id: "child-b", scope: "subagent", description: "Review" }
    ], turns: [{ ...view.turns[0], items: sources.map((source, index) => ({
      item_id: `message:${index}`, seq: index + 1, kind: "assistant_message",
      payload: { content: `Result ${index}`, source_kind: index === 2 ? "agent-message" : "subagent-settled", source_session_id: source }
    })) }] };
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === "/im/v1/conversations" ? { items: [] } : url.includes("/sessions/") ? { turns: [], next_cursor: null } : view
    )));
    renderWork();
    fireEvent.click(await screen.findByText("Inbox 唤醒"));
    for (const [index, source] of sources.entries()) {
      const card = screen.getByText(`Result ${index}`).closest(".im-work-assistant")!;
      fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "查看关联执行" }));
      await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith(
        `/im/v1/agents/global/work/sessions/${source}/turns?view=summary`,
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      ));
      expect(await screen.findByRole("heading", { name: source === "child-a" ? "Research" : "Review" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "关闭子轨迹" }));
    }
  });

  it("shows a repeated background source once while retaining distinct task returns", async () => {
    const result = { task_id: "task-a", task_type: "agent", agent_id: "researcher", status: "completed", result: "Shared result" };
    view = { ...view, turns: [{ ...view.turns[0], items: [
      { item_id: "message:first", seq: 1, kind: "assistant_message", payload: { content: "Reasoning result", background_returns: [result] } },
      { item_id: "message:second", seq: 2, kind: "assistant_message", payload: { content: "Delivery result", background_returns: [result] } },
      { item_id: "message:third", seq: 3, kind: "assistant_message", payload: { content: "Other task", background_returns: [{ ...result, task_id: "task-b" }] } }
    ] }] };
    renderWork();
    fireEvent.click(await screen.findByText("Inbox 唤醒"));
    expect(screen.getAllByTestId("process-background-return-toggle")).toHaveLength(2);
  });

  it.each([["manual", "Cron · 手动执行"], ["scheduled", "Cron · 定时执行"], [undefined, "Cron"]])("shows %s Cron metadata and actual session delivery with navigation", async (trigger, label) => {
    view = { ...view, other_executions: [{ session_id: "cron-session", scope: "cron", job_id: "report", trigger }] };
    const page = { turns: [{ ...view.turns[0], session_id: "cron-session", turn_id: "cron-turn", scope: "cron", job_id: "report", origin: "model", trigger: { kind: "cron", source: trigger }, items: [] }], next_cursor: null, control_items: [
      { item_id: "cron-trigger", kind: "cron_trigger", seq: 4, payload: { job_id: "report", trigger } },
      { item_id: "cron-delivery", kind: "cron_delivery", seq: 5, payload: { conversation_id: "target-chat", message_id: "sent-message", text: "Actual scheduled report" } }
    ] };
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []} : url.includes("/sessions/") ? page : view), { status: 200 }));
    const { router } = renderWork("/settings/agents/global?view=work&work_session=cron-session");
    await screen.findByText("执行记录");
    expect(screen.getAllByText(`${label} · report`).length).toBeGreaterThanOrEqual(2);
    if (!trigger) expect(screen.queryByText(/Cron · (手动|定时)执行/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("执行记录"));
    expect(screen.getByText("Actual scheduled report")).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "投递聊天 · 原消息" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/chat/target-chat"));
    expect(router.state.location.search).toBe("?message_id=sent-message&work_source=1");
  });

  it("labels a registered workflow execution using its real scope", async () => {
    view = { ...view, other_executions: [{ session_id: "workflow-session", scope: "workflow", title: "workflow:raw-title" }] };
    const page = { turns: [{ ...view.turns[0], session_id: "workflow-session", scope: "workflow", origin: "model", trigger: null, items: [] }], next_cursor: null, control_items: [] };
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []} : url.includes("/sessions/") ? page : view), { status: 200 }));
    renderWork("/settings/agents/global?view=work&work_session=workflow-session");
    await waitFor(() => expect(screen.getAllByText("Workflow 执行").length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByText("workflow:raw-title")).not.toBeInTheDocument();
  });

  it("keeps unavailable statistics unknown and renders offline pending permissions as neutral historical records", async () => {
    view = { ...view, node_connection_state: "offline", main_execution: "unknown", turns: [{ ...view.turns[0], status: "waiting_permission", items: [{ item_id: "permission:p", seq: 2, kind: "permission", payload: { request_id: "p", tool_name: "bash", tool_input: { command: "pwd" }, question: "Allow execution?", status: "pending", options: [{ id: "allow_once", label: "Allow", description: "" }] } }] }] };
    renderWork("/settings/agents/global?view=work", { canManage: true });
    fireEvent.click(await screen.findByText("Inbox 唤醒"));
    expect(screen.getAllByText("Token 未报告").length).toBeGreaterThan(0);
    expect(screen.getByText("节点离线 · 已保存记录")).toBeInTheDocument();
    const notice = await screen.findByTestId("work-permission-notice");
    expect(notice).toHaveAttribute("data-permission-state", "historical-pending");
    expect(notice).toHaveTextContent("历史未结算审批记录");
    expect(notice).toHaveTextContent("申请执行命令");
    expect(notice).toHaveTextContent("pwd");
    expect(screen.queryByRole("button", { name: /Allow|允许|拒绝/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("work-permission-go-chat")).not.toBeInTheDocument();
  });
});

it("renders named targets and hides lifecycle noise", async () => {
  view.turns[0].items.push(
    {item_id: "config", seq: 2, kind: "runtime_config_applied", payload: {model: "private-config"}},
    {item_id: "status", seq: 3, kind: "run_status", payload: {status: "completed"}},
    {item_id: "sent", seq: 4, kind: "tool", payload: {id: "sent", name: "send_message", status: "completed", input: {to: "group-a", text: "Delivery"}, detail: {target: "group-a", status: "ok", text: "Delivery"}}}
  );
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: [{id:"group-a",title:"Project A",type:"group",direct_kind:null,participants:[],participant_ids:[],owner_id:"alice",creator_id:"alice",created_at:"now",is_pinned:false,is_muted:false,unread_count:0,last_message_at:null,last_message_preview:null}]} : view)));
  renderWork();
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  fireEvent.click(await screen.findByRole("button", {name: /inbox.*Project A/}));
  expect(screen.queryByRole("link", {name: "Project A"})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: /send_message.*Project A/}));
  expect(screen.getByRole("link", {name: "Project A"})).toHaveAttribute("href", "/chat/group-a");
  expect(screen.queryByText("运行配置已应用")).not.toBeInTheDocument();
  expect(screen.queryByText("run_status")).not.toBeInTheDocument();
  expect(screen.queryByText("private-config")).not.toBeInTheDocument();
});

it("switches UI language without translating agent content", async () => {
  view.turns[0].items.push({item_id: "text", seq: 2, kind: "assistant_message", payload: {content: "原始正文"}});
  renderWork();
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  act(() => setLanguage("en"));
  expect(await screen.findByText("Inbox wake-up")).toBeInTheDocument();
  expect(screen.getByText("Agent response")).toBeInTheDocument();
  expect(screen.getByText("原始正文")).toBeInTheDocument();
});

it("shows empty and failed views with retry", async () => {
  view.turns = [];
  const result = renderWork();
  expect(await screen.findByText(/暂无工作记录/)).toBeInTheDocument();
  result.unmount();
  mocks.fetch.mockResolvedValue(new Response("Unavailable", {status: 503}));
  renderWork();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByRole("button", {name: "重试"})).toBeEnabled();
});

it("loads a newly available process page, refreshes its tools and restores it after Chat", async () => {
  let lateStatus = "running";
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? {items:[]} : url.includes("/items?") ? {items:[{item_id:"late",seq:101,kind:"tool",payload:{id:"late",name:"inbox",status:lateStatus,input:{action:"read",target:"group-b"},detail:{action:"read",target:"group-b",messages:[{message_id:"late-message",content:[{type:"text",text:"Later page message"}],source:{conversation_id:"group-b"}}]}}}],next_cursor:null} : view
  ),{status:200}));
  renderWork();
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  expect(screen.queryByRole("button",{name:"加载更多过程"})).not.toBeInTheDocument();
  view = {...view,revision:2,turns:[{...view.turns[0],next_items_cursor:"100",items:Array.from({length:100},(_,i)=>({item_id:`initial-${i}`,seq:i+1,kind:"thinking",payload:{text:`Thought ${i}`}}))}]};
  act(()=>mocks.subscribe.mock.calls[0][0].onEvent({eventType:"agent.work.updated",payload:{agent_id:"global"}}));
  fireEvent.click(await screen.findByRole("button",{name:"加载更多过程"}));
  fireEvent.click(await screen.findByRole("button",{name:/inbox.*group-b/}));
  expect(screen.queryByText("Later page message")).not.toBeInTheDocument();
  lateStatus = "completed";
  act(()=>mocks.subscribe.mock.calls[0][0].onEvent({eventType:"agent.work.updated",payload:{agent_id:"global"}}));
  expect(await screen.findByText("Later page message")).toBeVisible();
  fireEvent.click(screen.getByRole("link",{name:"原消息"}));
  fireEvent.click(await screen.findByRole("button",{name:"Return to work"}));
  expect(await screen.findByText("Later page message")).toBeVisible();
});

it("keeps historical Work permission items as neutral read-only notices even when the node is online", async () => {
  view = {...view,main_execution:"unknown",turns:[{...view.turns[0],status:"unknown",items:[{item_id:"permission:p",seq:1,kind:"permission",payload:{request_id:"p",tool_name:"bash",tool_input:{command:"pwd"},question:"Allow execution?",status:"pending",options:[{id:"allow_once",label:"Allow",description:""}]}}]}]};
  renderWork("/settings/agents/global?view=work", { canManage: true });
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  const notice = await screen.findByTestId("work-permission-notice");
  expect(notice).toHaveAttribute("data-permission-state", "historical-pending");
  expect(notice).toHaveTextContent("历史未结算审批记录");
  expect(screen.queryByRole("button",{name:/允许|拒绝/})).not.toBeInTheDocument();
  expect(screen.queryByTestId("work-permission-go-chat")).not.toBeInTheDocument();
});

it("shows repeated reasoning from one model output once while retaining its body and tool", async () => {
  view.turns[0].items = [
    { item_id: "event:first", seq: 1, kind: "assistant_message", payload: { run_id: "run", group_id: "group", message_id: "m1", content: "", reasoning_content: "Calculate dinner budget" } },
    { item_id: "event:second", seq: 2, kind: "assistant_message", payload: { run_id: "run", group_id: "group", message_id: "m2", content: "I will ask the budget agent.", reasoning_content: "Calculate dinner budget" } },
    { item_id: "tool:send", seq: 3, kind: "tool", payload: { id: "send", name: "send_message", status: "completed", input: { to: "budget", text: "Please calculate" } } }
  ];
  renderWork();
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  expect(screen.getAllByText("Calculate dinner budget")).toHaveLength(1);
  expect(screen.getByText("I will ask the budget agent.")).toBeVisible();
  expect(screen.getByText("send_message")).toBeVisible();
});

it("keeps new reasoning and identical wording from different model outputs", async () => {
  view.turns[0].items = [
    { item_id: "a", seq: 1, kind: "assistant_message", payload: { run_id: "run", group_id: "group", reasoning_content: "Check budget." } },
    { item_id: "b", seq: 2, kind: "assistant_message", payload: { run_id: "run", group_id: "group", reasoning_content: "Check budget. Then ask the planner." } },
    { item_id: "c", seq: 3, kind: "assistant_message", payload: { run_id: "run", group_id: "other", reasoning_content: "Check budget." } }
  ];
  renderWork();
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  expect(screen.getAllByText("Check budget.")).toHaveLength(2);
  expect(screen.getByText("Then ask the planner.")).toBeInTheDocument();
});


it.each([
  ['online', 'catching_up', '工作记录正在补齐，当前显示已保存内容。'],
  ['online', undefined, '当前显示已保存记录，最新进度尚未确认。'],
  ['online', 'unknown', '当前显示已保存记录，最新进度尚未确认。'],
  ['online', 'current', undefined],
  ['offline', 'catching_up', undefined],
] as const)('shows saved-record completeness for %s / %s without changing reported usage', async (connection, state, text) => {
  view={...view,node_connection_state:connection,record_sync_state:state,latest_main_usage:{turn_id:'turn',context_used:42,output:7}};
  const result=renderWork();
  await screen.findByText('最近已报告的主上下文');
  const callouts=result.container.querySelectorAll('.im-work-callout');
  expect(callouts).toHaveLength(text?1:0);
  if(text)expect(callouts[0]).toHaveTextContent(text);
  expect(result.container.querySelector('.im-work-latest')).toHaveTextContent('42');
});

it("refreshes only the separate head and opened active detail, and fills a new history gap on demand", async () => {
  const turn = (id: number, status = "completed", session = "main") => ({
    ...view.turns[0], session_id: session, turn_id: String(id), seq: id * 5, status,
    items: [], items_deferred: true,
  });
  const requested: string[] = [];
  let newest = 10;
  let revision = 20;
  let main = "main";
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url === "/im/v1/conversations") return new Response(JSON.stringify({items: []}));
    requested.push(url);
    const q = new URL(url, "http://nano.test").searchParams;
    if (url.includes("/items?")) {
      const delta = q.has("after_revision");
      const older = q.get("after_seq") === "1";
      const item = (second: boolean, changed = false) => ({
        item_id: second ? "second" : "first", seq: second ? 2 : 1, revision: changed ? 21 : second ? 20 : 19,
        kind: "message", payload: {text: changed ? "Updated same item" : second ? "Original second item" : "First item"},
      });
      return new Response(JSON.stringify(delta ? {items: revision > 20 && q.get("after_revision") === "20" ? [item(true, true)] : [], revision, next_cursor: null}
        : {items: [item(older)], revision: 20, next_cursor: older ? null : "1"}));
    }
    if (url.endsWith("/sessions/main")) return new Response(JSON.stringify({session_id: "main", scope: "global_main"}));
    const retired = url.includes("/sessions/main/");
    const id = retired ? "main" : main;
    const before = q.get("before_turn");
    const head = before ? Number(before) - 1 : retired ? 16 : newest;
    return new Response(JSON.stringify({
      ...view, catalog: "separate", main_session_id: id, revision,
      turns: [turn(head, head === 10 ? "running" : "completed", id), turn(head - 1, "completed", id)],
      next_cursor: String(head - 1), next_turn_id: String(head - 2),
    }));
  });
  renderWork();
  const card = (id: number, session = "main") => document.getElementById(`work-turn-${session}-${id}`);
  const notify = () => act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: "agent.work.updated", payload: {agent_id: "global"}}));
  await waitFor(() => expect(card(10)).toBeInTheDocument());
  fireEvent.click(card(10)!.querySelector("summary")!);
  expect(await screen.findByText("First item")).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name: "加载更多过程"}));
  expect(await screen.findByText("Original second item")).toBeVisible();

  for (const id of [8, 6, 4]) {
    reachEarlierPage();
    await waitFor(() => expect(card(id)).toBeInTheDocument());
  }
  const oldRequests = () => requested.filter(url => url.includes("before_turn=") || url.includes("after_seq=")).length;
  const originalReadCount = oldRequests();
  revision = 21;
  notify();
  expect(await screen.findByText("Updated same item")).toBeVisible();
  expect(screen.queryByText("Original second item")).not.toBeInTheDocument();
  expect(oldRequests()).toBe(originalReadCount);

  newest = 16;
  notify();
  await waitFor(() => expect(card(16)).toBeInTheDocument());
  expect(card(10)).toHaveAttribute("open");
  expect(card(4)).toBeInTheDocument();
  expect(await screen.findByText("中间轮次尚未加载")).toBeInTheDocument();
  expect(oldRequests()).toBe(originalReadCount);
  reachEarlierPage();
  await waitFor(() => expect(card(14)).toBeInTheDocument());
  reachEarlierPage();
  await waitFor(() => expect(card(12)).toBeInTheDocument());
  expect(screen.queryByText("中间轮次尚未加载")).not.toBeInTheDocument();
  expect(requested.filter(url => url.includes("before_turn=")).every(url => url.includes("/sessions/main/turns?"))).toBe(true);

  main = "replacement";
  newest = 10;
  notify();
  await waitFor(() => expect(card(10, "replacement")).toBeInTheDocument());
  expect(card(10)).not.toBeInTheDocument();
  reachEarlierPage();
  await waitFor(() => expect(card(8, "replacement")).toBeInTheDocument());
  expect(requested.at(-1)).toContain("/sessions/replacement/turns?");
});

it("opens a separate execution directly, without looking it up in the catalog", async () => {
  const calls: string[] = [];
  view = {...view, catalog: "separate", turns: [{...view.turns[0], items: [], items_deferred: true}]};
  mocks.fetch.mockImplementation(async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []}
      : url.includes("/items?") ? {items: [{item_id: "sender", seq: 5, kind: "message", payload: {text: "Child message", source_session_id: "old-direct-child"}}], revision: 5, next_cursor: null}
      : url.includes("/sessions/old-direct-child/turns") ? {turns: [], next_cursor: null}
      : url.endsWith("/sessions/old-direct-child") ? {session_id: "old-direct-child", scope: "subagent", description: "A deeply archived execution"}
      : view));
  });
  renderWork();
  fireEvent.click(await screen.findByText("Inbox 唤醒"));
  fireEvent.click(await screen.findByRole("button", {name: "查看关联执行"}));
  expect(await screen.findByText("A deeply archived execution")).toBeVisible();
  expect(calls.some(url => url.includes("/sessions/old-direct-child/turns?view=summary&catalog=separate"))).toBe(true);
  expect(calls.some(url => url.includes("/work/sessions?"))).toBe(false);
});

it("reads final item revisions after an older active request completes", async () => {
  let status = "running";
  let revision = 20;
  let release!: () => void;
  let deltas = 0;
  const item = (text: string, rev: number) => ({item_id: "result", seq: 1, revision: rev, kind: "message", payload: {text}});
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url === "/im/v1/conversations") return new Response(JSON.stringify({items: []}));
    if (url.includes("after_revision=")) {
      if (++deltas === 1) {
        await new Promise<void>(resolve => { release = resolve; });
        return new Response(JSON.stringify({items: [], next_cursor: null, revision: 20}));
      }
      return new Response(JSON.stringify({items: [item("Final result after pending fetch",22)], next_cursor: null, revision: 22}));
    }
    if (url.includes("/items?"))
      return new Response(JSON.stringify({items: [item("Old running result",20)], next_cursor: null, revision: 20}));
    return new Response(JSON.stringify({...view, catalog:"separate", revision, main_execution:status,
      turns:[{...view.turns[0], status, items:[], items_deferred:true}]}));
  });
  renderWork();
  const card = () => document.getElementById("work-turn-main-turn")!;
  const notify = () => act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType:"agent.work.updated",payload:{agent_id:"global"}}));
  await waitFor(() => expect(card()).toBeInTheDocument());
  fireEvent.click(card().querySelector("summary")!);
  expect(await screen.findByText("Old running result")).toBeVisible();
  revision=21;notify();
  await waitFor(() => expect(deltas).toBe(1));
  status="completed";revision=22;notify();
  await waitFor(() => expect(card().querySelector("summary")).toHaveTextContent("已完成"));
  release();
  expect(await screen.findByText("Final result after pending fetch")).toBeVisible();
  expect(deltas).toBe(2);
});

it("shows only confirmed execution destinations and opens the recorded workflow step turn", async () => {
  const receipt = {status: "created", agent: {agent_id: "new-agent"}, urls: {settings: "/settings/agents/new-agent"}};
  const tools = [
    {name: "agent_creation", status: "failed", input: {action: "create", agent_id: "requested"}},
    {name: "list_agents", status: "completed", detail: {agent_id: "old"}},
    {name: "workflow", status: "completed", input: {action: "save"}},
    {name: "read", status: "completed", detail: {child_session_id: "unverified"}},
    {name: "agent_creation", status: "completed", detail: receipt},
    {name: "workflow", status: "completed", input: {action: "launch"}},
  ];
  const links = [
    {kind: "child", session_id: "step-a", title: "Check totals", turn_id: "old-turn"},
    {kind: "child", session_id: "step-b", title: "Audit dates"},
  ] as const;
  view = {...view, catalog: "separate", timeline: "combined", turns: [{...view.turns[0], items: tools.map((payload, i) => ({
    item_id: `tool:${i}`, seq: i + 1, kind: "tool", payload, ...(i === 5 && {execution_links: [...links]}),
  }))}]};
  const oldTurn = {...view.turns[0], session_id: "step-a", turn_id: "old-turn", description: "Original totals check", origin: "background_task", trigger: undefined, scope: "subagent", items: []};
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? {items: []}
    : url.endsWith("/sessions/step-a/turns/old-turn") ? {turn: oldTurn, newer_turn_id: "latest", older_turn_id: null}
    : url.includes("/sessions/step-a/turns?") ? {turns: [], next_cursor: null}
    : url.endsWith("/sessions/step-a") ? {session_id: "step-a", scope: "workflow"}
    : view
  )));
  renderWork();
  await screen.findByText("list_agents");
  expect(screen.getAllByRole("button", {name: /查看子执行/})).toHaveLength(2);
  expect(screen.queryByRole("button", {name: /查看关联执行|选择关联执行/})).toBeNull();
  expect(screen.getByRole("link", {name: "打开 Agent"})).toHaveAttribute("href", "/settings/agents/new-agent");
  fireEvent.click(screen.getByRole("button", {name: /查看子执行.*Check totals/}));
  expect(await screen.findByText("Original totals check")).toBeVisible();
  expect(mocks.fetch.mock.calls.some(([url]) => url.includes("/work/sessions?"))).toBe(false);
});

it("reads only visible Work previews and loads the exact tool body when expanded", async () => {
  const main = {...view.turns[0], items: [], items_deferred: true, started_at: "2026-11-12T08:00:00Z"};
  const dreaming = {...main, seq: 2, session_id: "maintenance", origin: "dreaming", status: "failed",
    maintenance_stage: "consolidate", tool_count: 0, model_request_state: "none", usage: {total_tokens: 15},
    items_deferred: false, items: [{item_id: "closing", seq: 6, kind: "message", payload: {text: "Saved Dreaming result"}}]};
  const preview = {item_id: "tool:read", seq: 7, revision: 7, kind: "tool", detail_deferred: true,
    payload: {id: "read", name: "report_lookup", status: "completed", output: "Read report"}};
  const sent = {item_id: "tool:send", seq: 8, revision: 8, kind: "tool",
    payload: {id: "send", name: "send_message", status: "completed", work_facts: [
      {type: "message_sent", conversation_id: "group-a", message_id: "committed"},
    ]}};
  view = {...view, native_trajectory_supported: false, timeline: "combined", catalog: "separate", turns: [{...dreaming, native_trajectory_supported: true}, main]};
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? {items: []}
    : url.includes("/items?") ? {items: [preview, sent], revision: 8, next_cursor: null}
    : url.endsWith("/items/tool%3Aread") ? {...preview, detail_deferred: undefined, payload: {...preview.payload, input: {path: "/report.md"}, detail: {text: "actual stored report body"}}}
    : view
  ), {status: 200}));
  renderWork();
  const work = await screen.findByText("Inbox 唤醒");
  expect(screen.getByText(/Dreaming · 整合长期记忆/)).toBeVisible();
  expect(screen.getByText("0 次工具")).toBeVisible();
  expect(screen.getByText("15 tok")).toBeVisible();
  expect(screen.getByText("未发起模型请求")).toBeVisible();
  expect(screen.getByText("Saved Dreaming result")).toBeVisible();
  expect(screen.getByRole("button", {name: "查看 Dreaming 轨迹"})).toBeVisible();
  expect(mocks.fetch.mock.calls.some(([url]) => url.includes("/items?"))).toBe(false);

  reachEarlierPage(work.closest("article")!);
  const read = await screen.findByRole("button", {name: /report_lookup.*Read report/});
  expect(mocks.fetch.mock.calls.some(([url]) => url.includes("/items?view=preview&after_seq=0"))).toBe(true);
  expect(mocks.fetch.mock.calls.some(([url]) => url.endsWith("/items/tool%3Aread"))).toBe(false);
  const sentRow = screen.getByRole("button", {name: /send_message.*调用完成/}).closest("li")!;
  expect(within(sentRow).getByRole("link", {name: "原消息"})).toHaveAttribute("href", "/chat/group-a?message_id=committed&work_source=1");
  fireEvent.click(read);
  expect(await screen.findByText("actual stored report body")).toBeVisible();
  expect(screen.getByText("/report.md")).toBeVisible();
  expect(mocks.fetch.mock.calls.some(([url]) => url.endsWith("/items/tool%3Aread"))).toBe(true);
});

it("hides the Dreaming trace link for external CLI agents and labels repair feedback and receipts clearly", async () => {
  const dreaming = {
    ...view.turns[0],
    seq: 2,
    session_id: "dreaming-cli-1",
    turn_id: "dream-cli-1",
    origin: "dreaming",
    status: "failed",
    maintenance_stage: "consolidate",
    tool_count: 1,
    model_request_state: "requested",
    usage: { total_tokens: 120 },
    items_deferred: false,
    items: [
      { item_id: "git-1", seq: 1, kind: "message", payload: { role: "system", source_kind: "dreaming-git-status", text: "Repair attempt 1 of 3: uncommitted MEMORY.md" } },
      { item_id: "closing", seq: 2, kind: "message", payload: { role: "assistant", source_kind: "host_receipt", text: "Dreaming failed after 3 repairs" } },
    ],
  };
  view = { ...view, main_runtime: "codex", native_trajectory_supported: false, timeline: "combined", catalog: "separate", turns: [dreaming] };
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? { items: [] } : view,
  ), { status: 200 }));
  renderWork();
  expect(await screen.findByText(/Dreaming · 整合长期记忆/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "查看 Dreaming 轨迹" })).toBeNull();
  expect(screen.getByText("校验修复反馈")).toBeVisible();
  expect(screen.getByText("Repair attempt 1 of 3: uncommitted MEMORY.md")).toBeVisible();
  expect(screen.getByText("结果回执")).toBeVisible();
  expect(screen.getByText("Dreaming failed after 3 repairs")).toBeVisible();

  // Unknown native_trajectory_supported also fails closed.
  view = { ...view, native_trajectory_supported: undefined };
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? { items: [] } : view,
  ), { status: 200 }));
  renderWork();
  expect(screen.queryByRole("button", { name: "查看 Dreaming 轨迹" })).toBeNull();
});

it("loads combined history at the visible boundary and offers retry after a failure", async () => {
  const head = {...view.turns[0], seq: 4, turn_id: "latest"};
  const older = {...head, seq: 2, turn_id: "earlier"};
  view = {...view, timeline: "combined", catalog: "separate", turns: [head], next_turn_seq: 2};
  let attempts = 0;
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url === "/im/v1/conversations") return new Response(JSON.stringify({items: []}));
    if (!url.includes("before_seq=4")) return new Response(JSON.stringify(view));
    attempts += 1;
    return attempts === 1 ? new Response("Unavailable", {status: 503})
      : new Response(JSON.stringify({...view,turns: [older],next_cursor:null,next_turn_seq: null}));
  });
  renderWork();
  await screen.findByText("Inbox 唤醒");
  const boundary = earlierPage();
  for (const label of ["控制记录", "关联执行"]) {
    expect(screen.queryByText(label, {exact: true})).not.toBeInTheDocument();
  }
  reachEarlierPage(boundary, false);
  expect(attempts).toBe(0);
  reachEarlierPage(boundary);
  const retry = await screen.findByRole("button", {name: "重试"});
  expect(attempts).toBe(1);
  fireEvent.click(retry);
  await waitFor(() => expect(document.getElementById("work-turn-main-earlier")).toBeVisible());
  expect(attempts).toBe(2);
  expect(earlierPage()).toBeNull();
});

it("shows standalone and in-round compaction in Work", async () => {
  const started_at = "2026-11-12T08:00:00Z";
  const compaction = (item_id: string, seq: number, payload: Record<string, unknown>) => ({
    item_id, seq, observed_at: started_at, kind: "control_result",
    payload: {command: "compact", ...payload},
  });
  const round = {...view.turns[0], started_at, seq: 2, items: [
    {...view.turns[0].items[0], seq: 1},
    compaction("automatic", 3, {status: "completed", duration_ms: 42, replaced_tokens: 5230}),
  ]};
  const standalone = {...round, turn_id: "manual", seq: 4, origin: "context_compaction", usage: null,
    items: [compaction("manual", 4, {status: "failed", manual: true, error: "Compaction was interrupted"})]};
  view = {...view, timeline: "combined", catalog: "separate", turns: [standalone, round]};
  renderWork();
  const manual = await screen.findByText("/compact", {exact: false});
  const details = manual.closest("details")!;
  expect(details.querySelector("summary")).toHaveTextContent(/上下文压缩.*失败/);
  expect(screen.getByText("Compaction was interrupted")).not.toBeVisible();
  details.open = true;
  expect(screen.getByText("Compaction was interrupted")).toBeVisible();
  const article = screen.getByRole("heading", {name: "Inbox 唤醒"}).closest("article")!;
  const completed = within(article).getByText("上下文压缩").closest("details")!;
  expect(completed.querySelector("summary")).toHaveTextContent("已完成");
  completed.open = true;
  expect(within(completed).getByText("42 毫秒")).toBeVisible();
  expect(within(completed).getByText("5,230 tok")).toBeVisible();
});

it("opens nested delegation from its real graph node and restores the chosen window", async () => {
  let mainTokens = 900;
  const node = (session_id: string, parent_session_id: string | null, title: string, total_tokens: number | null, missing_turns = 0) => ({
    session_id, parent_session_id, title, status: "completed", usage: {total_tokens, reported_turns: Number(total_tokens !== null), missing_turns},
  });
  view = {...view, timeline: "combined", catalog: "separate", record_sync_state: "current", latest_main_usage: {turn_id: "turn", context_used: 42, output: 7}};
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? {items: []}
    : url.includes("/work/delegation") ? {revision:1,node_connection_state:'online',window:new URL(url,'http://im.test').searchParams.get('window'),from:'2026-01-01',until:'2026-01-02',main_session_id: "main", record_sync_state: url.includes("window=2h") ? "catching_up" : "unknown", nodes: [
      {session_id:"worker",parent_session_id:"main",scope:"worker",runtime:"codex",title:"核对报表",status:"completed",
        usage:{total_tokens:1234,reported_turns:1,missing_turns:1}},
      {session_id:"legacy-worker",parent_session_id:"main",scope:"worker",runtime:"dsh",title:"旧事项",status:"completed"},
      node("main", null, "Parent", mainTokens), node("child", "main", "First child", 40), node("nested", "child", "Second child", 10),
      ...url.includes("window=3d") ? [node("old", "main", "Old delegation", null, 2)] : [],
    ], next_cursor: null}
    : url.includes("/sessions/nested/turns") ? {turns: [], next_cursor: null}
    : url.endsWith("/sessions/nested") ? {session_id: "nested", scope: "subagent", title: "Second child"}
    : view
  ), {status: 200}));
  const {router} = renderWork();
  expect(await screen.findByText("主上下文（最近报告）")).toBeVisible();
  expect(screen.getByRole("button", {name:"工作记录"})).toHaveAttribute("aria-pressed","true");
  expect(screen.getByRole("button", {name:"原生轨迹"})).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name:"派工关系"}));
  expect(await screen.findByText("900 tok")).toBeVisible();
  expect(screen.getByText("已保存记录", {exact: true})).toHaveAttribute("role", "status");
  expect(screen.getByText("40 tok")).toBeVisible();
  const worker = screen.getByText("核对报表").closest("[data-work-node]")!;
  expect(worker).toHaveTextContent("Codex · 已完成");
  expect(worker).toHaveTextContent(/2 轮累计.*1.23K tok.*1\/2 轮次已报告/);
  expect(screen.getByText("旧事项").closest("[data-work-node]")).toHaveTextContent("轮次及 Token 未报告");
  expect(screen.queryByRole("button", {name:/核对报表/})).toBeNull();
  expect(document.querySelectorAll(".im-work-graph-edges path[marker-end]")).toHaveLength(5);
  expect(screen.getByRole("button", {name: /Old delegation.*2 轮累计.*Token 未报告.*0\/2 轮次已报告/})).toBeVisible();
  mainTokens = 950;
  act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: "agent.work.updated", payload: {agent_id: "global"}}));
  expect(await screen.findByText("950 tok")).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", {name: "活动范围"}), {target: {value: "2h"}});
  expect(await screen.findByText("记录同步中", {exact: true})).toHaveAttribute("role", "status");
  expect(screen.getByText("950 tok")).toBeVisible();
  expect(screen.queryByRole("button", {name: /Old delegation/})).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", {name: /Second child.*10 tok/}));
  expect(await screen.findByRole("heading", {name: "Second child"})).toBeVisible();
  expect(screen.queryByRole("heading", {name: "主 Agent"})).not.toBeInTheDocument();
  expect(screen.queryByText("主上下文（最近报告）")).not.toBeInTheDocument();
  expect(screen.queryByText("执行记录", {exact: true})).not.toBeInTheDocument();
  expect(screen.queryByRole("button", {name: "← 返回发起位置"})).not.toBeInTheDocument();
  expect(screen.queryByRole("button", {name: "关闭子轨迹"})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name: "查看原生轨迹"}));
  expect(await screen.findByText("Native trajectory")).toBeVisible();
  expect(new URLSearchParams(router.state.location.search).get("execution")).toBe("nested");
  expect(screen.queryByRole("combobox", {name: "当前执行"})).not.toBeInTheDocument();
  expect(mocks.fetch.mock.calls.some(([url]) => url.includes("/work/sessions?"))).toBe(false);
  fireEvent.click(screen.getByRole("button", {name:"工作记录"}));
  expect(await screen.findByRole("heading", {name: "Second child"})).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name: "← 返回派工关系"}));
  const range = screen.getByRole("combobox", {name: "活动范围"});
  expect(range).toHaveValue("2h");
  mainTokens = 960;
  fireEvent.change(range, {target: {value: "3d"}});
  expect(screen.queryByText("950 tok")).not.toBeInTheDocument();
  expect(await screen.findByText("960 tok")).toBeVisible();
});

it("opens saved Cron delivery from the on-demand history in delegation", async () => {
  view = {...view, timeline: "combined", catalog: "separate", record_sync_state: "current"};
  const session = {session_id: "cron-history", scope: "cron", title: "Saved Cron", job_id: "report"};
  const delivery = {item_id: "sent", kind: "cron_delivery", seq: 5,
    payload: {conversation_id: "target-chat", message_id: "sent-message", text: "Saved report"}};
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url === "/im/v1/conversations" ? {items: []}
    : url.includes("/work/delegation") ? {revision:1,node_connection_state:'online',window:'3d',from:'2026-01-01',until:'2026-01-02',main_session_id:'main',record_sync_state:"current",nodes:[],next_cursor:null}
    : url.includes("/work/sessions?historical=1") ? {sessions: [session], next_cursor: null}
    : url.includes("/sessions/cron-history/controls") ? {items: [delivery], next_cursor: null}
    : url.includes("/sessions/cron-history/turns") ? {turns: [], next_cursor: null}
    : url.endsWith("/sessions/cron-history") ? session : view)));
  renderWork();
  fireEvent.click(await screen.findByRole("button", {name:"派工关系"}));
  expect(mocks.fetch.mock.calls.some(([url]) => url.includes("historical=1"))).toBe(false);
  const history = screen.getByText("历史主执行与定时任务").closest("details")!;
  history.open = true;
  fireEvent(history, new Event("toggle"));
  fireEvent.click(await screen.findByRole("button", {name: /Saved Cron/}));
  const deliveries = (await screen.findByText("定时任务投递记录")).closest("details")!;
  deliveries.open = true;
  const receipt = within(deliveries).getAllByText("Cron 实际投递")[0].closest("details")!;
  receipt.open = true;
  expect(within(receipt).getByRole("link", {name: "投递聊天 · 原消息"})).toHaveAttribute("href", "/chat/target-chat?message_id=sent-message&work_source=1");
});

it("retains saved records through transient refresh failure and hides them when Work access is revoked", async () => {
  let status = 200;
  view = {...view, timeline: "combined", catalog: "separate"};
  mocks.fetch.mockImplementation(async (url: string) => url === "/im/v1/conversations"
    ? new Response(JSON.stringify({items: []}))
    : new Response(JSON.stringify(status === 200 ? view : {detail: "work unavailable"}), {status}));
  renderWork();
  expect(await screen.findByText("Inbox 唤醒")).toBeVisible();
  const notify = () => act(() => mocks.subscribe.mock.calls[0][0].onEvent({
    eventType: "agent.work.updated", payload: {agent_id: "global"},
  }));
  status = 503;
  notify();
  expect(await screen.findByText(/工作记录读取失败.*503/)).toBeVisible();
  expect(screen.getByText("Inbox 唤醒")).toBeVisible();

  status = 403;
  notify();
  expect(await screen.findByRole("alert")).toHaveTextContent(/403/);
  expect(screen.queryByText("Inbox 唤醒")).not.toBeInTheDocument();
});

it('replaces an in-flight first Work read when the Agent becomes ready at the same revision', async () => {
  let firstSignal: AbortSignal | undefined;
  let release!: () => void;
  const held = new Promise<void>(resolve => {release = resolve;});
  let reads = 0;
  mocks.fetch.mockImplementation(async (url: string, options?: RequestInit) => {
    if (!url.includes('/work?')) return Response.json({items:[]});
    if (++reads === 1) {
      firstSignal = options?.signal ?? undefined;
      await held;
      return Response.json({...view,record_sync_state:'catching_up'});
    }
    return Response.json({...view,record_sync_state:'current'});
  });
  renderWork();
  try {
    await waitFor(() => expect(firstSignal).toBeDefined());
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({
      eventType:'agent.work.updated',payload:{agent_id:'global',readiness_changed:true,revision:1},
    }));
    await waitFor(() => expect(reads).toBe(2));
    expect(firstSignal?.aborted).toBe(true);
  } finally { release(); }
});

it.each(workerRuntimes)(
  "opens %s worker records from the graph and updates its real tool in place", async (runtime) => {
    const framework = workerRuntimeNames[runtime];
    expect(framework).toMatch(/\S/);
    const tool = "inspect";
    const session = {session_id: "external", parent_session_id: "main", scope: "worker", title: "核对账单",
      runtime, has_work_records: true, status: "running", latest_tool: {name: tool}};
    const workerTurn = {...view.turns[0], session_id: session.session_id, turn_id: "first", scope: "worker",
      trigger: {kind: "background_task"}, items: [], items_deferred: true};
    const message = (seq: number, role: string, text: string) => ({
      item_id: `msg-${seq}`, kind: "message", seq, revision: seq, payload: {role, text},
    });
    let finished = false;
    const call = () => ({item_id: "tool:1", kind: "tool", seq: 2, revision: finished ? 3 : 2, payload: {
      name: tool, input: {command: "wc -l ledger.csv"}, status: finished ? "completed" : "running",
      ...(finished && {detail: {content: "18 ledger.csv"}}),
    }});
    view = {...view, timeline: "combined", catalog: "separate"};
    mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
      url === "/im/v1/conversations" ? {items: []}
      : url.includes("/work/delegation?") ? {revision:1,node_connection_state:'online',window:'3d',from:'2026-01-01',until:'2026-01-02',next_cursor:null,main_session_id: "main", record_sync_state: "current", nodes: [
        {session_id: "main", title: "Root", status: "idle"}, session,
      ]}
      : url.endsWith("/sessions/external") ? session
      : url.includes("/items?") ? {
        items: url.includes("after_revision=")
          ? [call(), message(4, "assistant", "共 18 行。")] : [message(1, "user", "请核对账单"), call()],
        revision: finished ? 4 : 2, next_cursor: null,
      }
      : url.includes("/sessions/external/turns?") ? {turns: [{...workerTurn, status: finished ? "completed" : "running", ...(finished && runtime === "antigravity" ? {usage: {context_used: 12000, context_window: 100000, output: 180, cache_read_tokens: 9000, cache_total_input_tokens: 12000, total_tokens: 12180}} : {})}], next_cursor: null}
      : view)));
    const {router} = renderWork("/settings/agents/global?view=work&work_view=delegation");
    fireEvent.click(await screen.findByRole("button", {name: new RegExp(`核对账单.*${framework}.*最近调用.*${tool}`)}));
    const worker = (await screen.findByRole("heading", {name: "核对账单"})).closest("aside")!;
    expect(within(worker).getByText(framework)).toBeVisible();
    if (runtime === "dsh") expect(screen.getByRole("button", {name: "原生轨迹"})).toBeVisible();
    else {
      expect(screen.queryByRole("button", {name: "原生轨迹"})).toBeNull();
      expect(screen.queryByRole("button", {name: "查看原生轨迹"})).toBeNull();
    }
    const article = (await within(worker).findByRole("heading", {name: "任务执行"})).closest("article")!;
    reachEarlierPage(article);
    expect(await within(article).findByText("任务输入")).toBeVisible();
    expect(within(article).getByText("请核对账单")).toBeVisible();
    fireEvent.click(within(article).getByRole("button", {name: new RegExp(`${tool}.*调用中`)}));
    expect(within(article).getByText("command")).toBeVisible();
    finished = true;
    act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: "agent.work.updated", payload: {agent_id: "global"}}));
    expect(await within(article).findByText("18 ledger.csv")).toBeVisible();
    expect(within(article).getByText("共 18 行。")).toBeVisible();
    expect(within(article).getAllByTestId("process-item")).toHaveLength(1);
    if (runtime === "antigravity") {
      const usageSummary = within(article).getByText("本轮统计").closest("summary")!;
      expect(usageSummary).toHaveTextContent(/12,000.*12%.*12\.18K tok/);
      usageSummary.closest("details")!.open = true;
      expect(within(article).getByText("/ 100,000")).toBeVisible();
      expect(within(article).getByText("9,000 (75%)")).toBeVisible();
    }
    fireEvent.click(screen.getByRole("button", {name: "← 返回派工关系"}));
    expect(await screen.findByRole("button", {name: /核对账单/})).toBeVisible();
    await act(() => router.navigate("/settings/agents/global?view=work&work_view=trajectory&execution=external"));
    if (runtime === "dsh") {
      expect(await screen.findByText("Native trajectory")).toBeVisible();
      return;
    }
    await waitFor(() => expect(router.state.location.search).toBe("?view=work&work_session=external"));
    expect(screen.queryByText("Native trajectory")).toBeNull();
  },
);

it("links dispatch, follow-up and report cards when worker records arrive after the parent turn ended", async () => {
  view = {...view, timeline: "combined", catalog: "separate", worker_records_revision: 0, execution_links_revision: 0,
    turns: [{...view.turns[0], items: [], status: "completed", items_deferred: true}]};
  const session = {session_id: "external", scope: "worker", title: "审阅文稿", runtime: "claude", has_work_records: true};
  const items = () => [
    ...["start", "send"].map((action, i) => ({item_id: `tool:${action}`, kind: "tool", seq: i + 1,
      ...(view.execution_links_revision ? {execution_links: [{kind: action === "start" ? "child" : "related", session_id: "external"}]} : {execution_links_pending: true}), payload: {
      name: "delegate_worker", input: {action, worker_id: "external"}, status: "completed",
      ...(view.worker_records_revision ? {child_session_id: "external"} : {worker_relation: true}),
    }})),
    {item_id: "report", kind: "message", seq: 3, payload: {source_kind: "worker-report", source_worker_id: "external",
      text: "已检查", ...(view.worker_records_revision && {source_session_id: "external"})}},
  ];
  mocks.fetch.mockImplementation(async (url: string) => {
    const query = new URL(url, "http://nano.test").searchParams;
    return new Response(JSON.stringify(url === "/im/v1/conversations" ? {items: []}
      : url.includes("/items?") ? {items: query.get("limit") === "1" ? [items()[Number(query.get("after_seq"))]] : items(), revision: 3,next_cursor:null}
      : url.includes("/sessions/external/turns?") ? {turns: [], next_cursor: null}
      : url.endsWith("/sessions/external") ? session : view));
  });
  renderWork();
  const article = (await screen.findByRole("heading", {name: "Inbox 唤醒"})).closest("article")!;
  reachEarlierPage(article);
  expect(await within(article).findByText("已检查")).toBeVisible();
  expect(within(article).queryByRole("button", {name: /查看子执行|查看关联执行/})).toBeNull();
  view = {...view, worker_records_revision: 5, execution_links_revision: 5, revision: 6};
  act(() => mocks.subscribe.mock.calls[0][0].onEvent({eventType: "agent.work.updated", payload: {agent_id: "global"}}));
  await waitFor(() => expect(within(article).getAllByRole("button", {name: "查看子执行"})).toHaveLength(1));
  expect(within(article).getAllByRole("button", {name: /查看关联执行/})).toHaveLength(2);
  const followUp = within(article).getByRole("button", {name: /delegate_worker.*追加要求/}).closest("li")!;
  fireEvent.click(within(followUp).getByRole("button", {name: "查看关联执行"}));
  expect(await screen.findByRole("heading", {name: "审阅文稿"})).toBeVisible();
  expect(screen.queryByRole("button", {name: "原生轨迹"})).toBeNull();
  fireEvent.click(screen.getByRole("button", {name: "← 返回发起位置"}));
  expect(await screen.findByText("已检查")).toBeVisible();
});

it("refreshes 32 loaded delegations in two reads and defers hidden events until visible", async () => {
  view = {...view, timeline:"combined", catalog:"separate", turns:[]};
  let last = "Earlier";
  const reads: string[] = [];
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url === "/im/v1/conversations") return Response.json({items:[]});
    if (!url.includes("/work/delegation")) return Response.json(view);
    reads.push(url);
    const q = new URL(url, "http://im.test").searchParams;
    const start = Number(q.get("after_session"));
    const end = Math.min(32, start + Number(q.get("limit")));
    return Response.json({revision:1,node_connection_state:"online",record_sync_state:"current",window:"3d",
      from:"2026-01-01",until:"2026-01-04",main_session_id:null,next_cursor:end < 32 ? String(end) : null,
      nodes:Array.from({length:end-start}, (_,i) => ({
        session_id:String(start+i+1),status:"running",title:start+i===31 ? last : "Job "+(start+i+1),
      }))});
  });
  renderWork("/settings/agents/global?view=work&work_view=delegation");
  fireEvent.click(await screen.findByRole("button",{name:"加载更多"}));
  expect(await screen.findByText("Earlier")).toBeVisible();
  expect(reads).toHaveLength(2);
  expect(reads[1]).toContain("until=2026-01-04");
  reads.length = 0;
  last = "Updated";
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  try {
    const subscriber = mocks.subscribe.mock.calls[0][0];
    act(() => {
      for (let i=0; i<20; i++) subscriber.onEvent({eventType:"agent.work.updated",payload:{agent_id:"global"}});
      subscriber.onRecovery();
    });
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 550)));
    expect(reads).toHaveLength(0);
  } finally { hidden.mockRestore(); }
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByText("Updated")).toBeVisible();
  expect(reads).toHaveLength(2);
  expect(screen.getByText("Job 1")).toBeVisible();
});

describe("main turn wait", () => {
  const target = {session_id:"main",turn_id:"turn",native_turn:42,node_epoch:2,segment_id:"seg"};
  const retry = {segment_id:"seg",started_ms:1000,retry_count:0,last_retry_ms:null,reason:"timeout" as const};
  const progress = {session_id:"main",turn_id:"turn",phase:"retrying" as const,since_ms:1000,server_ms:181000,quiet:false,retry};
  function begin(owner = false) {
    view.record_sync_state = "current";
    view.turns[0].items[0].payload.status = "completed";
    view.progress = owner ? {...progress,stop_target:target} : progress;
    Element.prototype.scrollIntoView = vi.fn();
    renderWork("/settings/agents/global?view=work&wait_session=main&wait_turn=turn");
  }
  function changed() {
    mocks.subscribe.mock.calls[0][0].onEvent({eventType:"agent.work.updated",payload:{agent_id:"global"}});
  }
  it("withdraws live controls offline and waits for fresh confirmation on reconnect",async()=>{
    begin(true);
    await screen.findByText("已重试 0 次");
    fireEvent.click(screen.getByRole("button",{name:/查看详情/}));
    expect(screen.getByText("停止本轮")).toBeVisible();
    fireEvent(window,new Event("offline"));
    expect(screen.queryByText("停止本轮")).toBeNull();
    expect(screen.queryByText("已重试 0 次")).toBeNull();
    view.progress = {...progress,retry:{...retry,retry_count:2,last_retry_ms:60000}};
    fireEvent(window,new Event("online"));
    expect(screen.queryByText("已重试 0 次")).toBeNull();
    expect(await screen.findByText("已重试 2 次")).toBeVisible();
    expect(screen.queryByText("停止本轮")).toBeNull();
  });
  it("keeps one expanded summary across same-revision updates and final history", async () => {
    begin();
    expect(await screen.findByText("已重试 0 次")).toBeVisible();
    fireEvent.click(screen.getByRole("button",{name:/查看详情/}));
    expect(screen.getByText("尚未开始")).toBeVisible();
    expect(screen.queryByText("停止本轮")).toBeNull();
    const many = {...retry,retry_count:100000,last_retry_ms:170000};
    view.progress = {...progress,retry:many};
    changed();
    expect(await screen.findByText("已重试 100,000 次")).toBeVisible();
    expect(document.querySelectorAll("dt")).toHaveLength(3);
    view.turns[0].items.push({kind:"retry_summary",item_id:"final",seq:2,payload:{...many,ended_ms:121000,outcome:"recovered"}});
    changed();
    expect(await screen.findByText("模型已恢复响应")).toBeVisible();
    expect(screen.getByText("共等待 2 分钟")).toBeVisible();
    expect(screen.getAllByText("最近错误")).toHaveLength(1);
    expect(screen.queryByText(/正在重试/)).toBeNull();
  });

  it("checks an uncertain stop with the same operation id", async () => {
    begin(true);
    fireEvent.click(await screen.findByRole("button",{name:/查看详情/}));
    fireEvent.click(screen.getByText("停止本轮"));
    const requests: string[] = [];
    mocks.fetch.mockImplementation(async (url:string,init:RequestInit)=>{
      if (url.endsWith("/stop")) {
        requests.push(String(init.body));
        if (requests.length === 1) throw new Error("lost response");
        return new Response(JSON.stringify({status:"stopped",paused:1}));
      }
      return new Response(JSON.stringify(view));
    });
    fireEvent.click(screen.getByText("确认停止"));
    expect(await screen.findByText("停止结果待确认")).toBeVisible();
    expect(screen.queryByText("本轮已停止")).toBeNull();
    fireEvent.click(screen.getByText("查询结果"));
    expect(await screen.findByText("本轮已停止")).toBeVisible();
    expect(requests).toEqual([requests[0],requests[0]]);
    expect(screen.queryByText("停止本轮")).toBeNull();
    view.progress = undefined;
    view.turns[0].items.push({kind:"retry_summary",item_id:"final",seq:2,payload:{...retry,ended_ms:181000,outcome:"interrupted"}});
    changed();
    await screen.findByText("共等待 3 分钟");
    expect(screen.getAllByText("本轮已停止")).toHaveLength(1);
  });

  it("cancels safely and submits only the originally confirmed target after a segment change", async () => {
    begin(true);
    fireEvent.click(await screen.findByRole("button",{name:/查看详情/}));
    const stop = await screen.findByText("停止本轮");
    fireEvent.click(stop);
    expect(screen.getByRole("dialog")).toHaveTextContent(/立即中断.*排队等待的其他消息.*不会.*撤销/);
    expect(screen.getByText("继续运行")).toHaveFocus();
    fireEvent.click(screen.getByText("继续运行"));
    expect(mocks.fetch.mock.calls.some(([url])=>url.endsWith("/stop"))).toBe(false);
    fireEvent.click(screen.getByText("停止本轮"));
    expect(screen.getByRole("dialog")).toBeVisible();
    view.progress = {...progress,phase:"generating",retry:undefined};
    changed();
    await screen.findByText("正在生成回复");
    mocks.fetch.mockImplementation(async (url:string)=>new Response(JSON.stringify(url.endsWith("/stop") ? {status:"stale"} : view)));
    fireEvent.click(screen.getByText("确认停止"));
    expect(await screen.findByText("重试状态已变化，未停止")).toBeVisible();
    const [,request] = mocks.fetch.mock.calls.find(([url])=>url.endsWith("/work/stop"))!;
    expect(JSON.parse(request.body)).toEqual({target,operation_id:expect.any(String)});
  });

  it("shows toolbar Stop turn for Owner, suppresses duplicate retry TurnStop, and executes shared stop flow", async () => {
    const cancelCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    view.record_sync_state = "current";
    view.main_execution = "running";
    view.turns[0].status = "running";
    view.turns[0].items[0].payload.status = "completed";
    view.progress = { ...progress, stop_target: target };
    mocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/im/v1/conversations") return new Response(JSON.stringify({ items: [] }));
      if (url.endsWith("/work/stop") && init?.method === "POST") {
        cancelCalls.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ status: "stopped", paused: 1 }));
      }
      return new Response(JSON.stringify(view));
    });

    renderWork("/settings/agents/global?view=work", { canManage: true });
    const toolbarStop = await screen.findByTestId("full-work-stop-btn");
    expect(toolbarStop).toHaveTextContent("停止本轮");

    // Expand retry summary: duplicate retry-section "停止本轮" button is suppressed while toolbar button is visible!
    fireEvent.click(screen.getByText("Inbox 唤醒"));
    fireEvent.click(await screen.findByRole("button", { name: /查看详情/ }));
    expect(screen.getAllByText("停止本轮")).toHaveLength(1);

    fireEvent.click(toolbarStop);
    const dialog = await screen.findByTestId("full-work-stop-dialog");
    expect(dialog).toHaveTextContent(/不会停用该助手/);
    fireEvent.click(screen.getByTestId("full-work-confirm-stop"));
    await waitFor(() => expect(cancelCalls).toHaveLength(1));
    expect(await screen.findByTestId("full-work-stop-status")).toHaveTextContent("本轮已停止");
  });

  it("hides toolbar Stop turn for non-owners and shows it for waiting_permission when owner", async () => {
    view.main_execution = "waiting_permission";
    view.turns[0].status = "waiting_permission";
    const nonOwner = renderWork("/settings/agents/global?view=work", { canManage: false });
    await screen.findByText("Inbox 唤醒");
    expect(screen.queryByTestId("full-work-stop-btn")).not.toBeInTheDocument();
    nonOwner.unmount();

    renderWork("/settings/agents/global?view=work", { canManage: true });
    await screen.findByText("Inbox 唤醒");
    expect(screen.getByTestId("full-work-stop-btn")).toBeVisible();
  });
});
