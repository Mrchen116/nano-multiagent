import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { authFetch } from "../../auth/auth-fetch";
import { renderRouter } from "../../../test/render-router";
import { useSidebarAgentWork } from "./sidebar-agent-work-stream";
import { SidebarAgentWorkView } from "./sidebar-agent-work-view";

const stream = vi.hoisted(() => ({ sub: null as any }));

vi.mock("../../../realtime/user-stream", () => ({
  subscribeUserStream: (s: any) => {
    stream.sub = s;
    return () => {};
  },
}));
vi.mock("../../auth/auth-fetch", () => ({ authFetch: vi.fn() }));

beforeEach(() => {
  setLanguage("zh");
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const turn = (id: string, seq = 1) => ({
  session_id: "s",
  turn_id: id,
  seq,
  status: "running",
  usage: null,
  items: [],
  items_deferred: true,
  next_items_cursor: null,
});

const view = (turns: any[], revision = 1) => ({
  root_agent_id: "a",
  main_session_id: "s",
  revision,
  node_connection_state: "online",
  main_execution: "running",
  latest_main_usage: null,
  other_executions: [],
  turns,
  next_cursor: null,
  timeline: "combined",
  catalog: "separate",
});

const items = (msg: string, id = "i1", seq = 1) => ({
  items: [{ item_id: id, seq, kind: "message", payload: { role: "assistant", text: msg } }],
  next_cursor: null,
});

const run = () => renderHook(() => useSidebarAgentWork({ agentId: "a" }));
const update = () =>
  act(() => stream.sub.onEvent({ eventType: "agent.work.updated", payload: { agent_id: "a" } }));

const mountWork = (overrides = {}) =>
  renderRouter({
    initialEntries: ["/chat"],
    routes: [
      {
        path: "/chat",
        element: (
          <SidebarAgentWorkView
            source={{ kind: "agent_work", agentId: "a", agentName: "A", canManage: true, ...overrides }}
          />
        ),
      },
    ],
  });

it("retains and hydrates maintenance records on the combined first page", async () => {
  vi.mocked(authFetch).mockImplementation(async (path) =>
    Response.json(
      String(path).includes("/items")
        ? items("content")
        : view([
            { ...turn("maint", 2), session_id: "dream", origin: "dreaming", status: "completed" },
            turn("main", 1),
          ]),
    ),
  );
  const { result } = run();
  await waitFor(() => expect(result.current.turns.map((t) => t.turn_id)).toEqual(["main", "maint"]));
  await waitFor(() => expect(result.current.turns[1]?.items[0]?.payload.text).toBe("content"));
});

it("ignores late snapshot responses with an older revision so completed state never regresses", async () => {
  let count = 0;
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => (release = resolve));
  vi.mocked(authFetch).mockImplementation(async (path) => {
    if (String(path).includes("/items")) return Response.json(items("x"));
    const n = ++count;
    if (n === 1) await delayed;
    return Response.json(view([{ ...turn("t"), status: n === 1 ? "running" : "completed" }], n));
  });

  const { result } = run();
  update();
  await waitFor(() => expect(result.current.view?.revision).toBe(2));
  expect(result.current.turns[0]?.status).toBe("completed");

  await act(async () => {
    release();
    await delayed;
  });
  expect(result.current.view?.revision).toBe(2);
  expect(result.current.turns[0]?.status).toBe("completed");
});

it("automatically fetches all pages of a single long turn until the final answer is displayed", async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    item_id: "i" + i,
    seq: i + 1,
    kind: "message",
    payload: { role: "assistant", text: "line-" + (i + 1) },
  }));
  const calls: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (path) => {
    const url = String(path);
    if (!url.includes("/items")) return Response.json(view([turn("t")]));
    calls.push(url);
    return Response.json(
      url.includes("after_seq=20") ? items("final result", "i20", 21) : { items: rows, next_cursor: "20" },
    );
  });

  mountWork();
  await screen.findByText("line-20");
  expect(await screen.findByText("final result")).toBeInTheDocument();
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain("after_seq=20");
});

it("strips child work_session query param from full work link after returning to main execution", async () => {
  vi.mocked(authFetch).mockImplementation(async (path) =>
    Response.json(String(path).includes("/items") ? items("content") : view([])),
  );
  mountWork({ sessionId: "child", workHref: "/settings/agents/a?view=work&work_session=child" });
  const back = await screen.findByTestId("sidebar-work-sub-breadcrumb");
  expect(screen.getByTestId("sidebar-work-open-full").getAttribute("href")).toContain("work_session=child");

  fireEvent.click(back.querySelector("button")!);
  await waitFor(() => expect(screen.queryByTestId("sidebar-work-sub-breadcrumb")).toBeNull());
  expect(screen.getByTestId("sidebar-work-open-full").getAttribute("href")).toBe("/settings/agents/a?view=work");
});

it("re-hydrates turn items when summary revision advances while an earlier item fetch is in flight", async () => {
  let rev = 1;
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  vi.mocked(authFetch).mockImplementation(async (path) => {
    const n = rev;
    if (String(path).includes("/items")) {
      calls++;
      if (n === 1) await delayed;
      return Response.json(items("v" + n));
    }
    return Response.json(view([{ ...turn("t"), status: n === 1 ? "running" : "completed" }], n));
  });

  const { result } = run();
  await waitFor(() => expect(calls).toBe(1));
  rev = 2;
  update();
  await waitFor(() => expect(result.current.turns[0]?.status).toBe("completed"));

  await act(async () => {
    release();
    await delayed;
  });
  await waitFor(() => expect(result.current.turns[0]?.items[0]?.payload.text).toBe("v2"));
  expect(calls).toBe(2);
  expect(result.current.turns[0]?.status).toBe("completed");
});

it("freezes stop target when opening confirmation dialog and never stops a newly started turn B", async () => {
  let second = false;
  const sent: any[] = [];
  vi.mocked(authFetch).mockImplementation(async (path, init) => {
    if (String(path).endsWith("/cancel")) {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ status: "stopped" });
    }
    const id = second ? "B" : "A";
    return Response.json(
      view(
        [{ ...turn(id, second ? 2 : 1), items: items("turn-" + id).items, items_deferred: false }],
        second ? 2 : 1,
      ),
    );
  });

  mountWork();
  await screen.findByText("turn-A");
  fireEvent.click(screen.getByTestId("sidebar-work-stop-btn"));
  const confirm = await screen.findByTestId("sidebar-work-confirm-stop");

  second = true;
  update();
  await screen.findByText("turn-B");

  fireEvent.click(confirm);
  expect(sent).toHaveLength(0);
  expect(await screen.findByTestId("sidebar-work-stop-status")).toHaveTextContent("本轮已结束");

  fireEvent.click(screen.getByTestId("sidebar-work-stop-btn"));
  fireEvent.click(await screen.findByTestId("sidebar-work-confirm-stop"));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.turn_id).toBe("B");
});

it("reuses the original frozen turn_id when checking pending stop result and converges to stale on 409", async () => {
  const sent: any[] = [];
  vi.mocked(authFetch).mockImplementation(async (path, init) => {
    if (String(path).endsWith("/cancel")) {
      sent.push(JSON.parse(String(init?.body)));
      return sent.length === 1
        ? Response.json({ status: "pending" })
        : Response.json({ detail: "operation_id_reused" }, { status: 409 });
    }
    const id = sent.length ? "B" : "A";
    return Response.json(
      view(
        [{ ...turn(id, sent.length ? 2 : 1), items: items("turn-" + id).items, items_deferred: false }],
        sent.length ? 2 : 1,
      ),
    );
  });

  mountWork();
  await screen.findByText("turn-A");
  fireEvent.click(screen.getByTestId("sidebar-work-stop-btn"));
  fireEvent.click(await screen.findByTestId("sidebar-work-confirm-stop"));
  await screen.findByText("turn-B");

  fireEvent.click(screen.getByTestId("sidebar-work-stop-status").querySelector("button")!);
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0].operation_id).toBe(sent[1].operation_id);
  expect(sent[0].turn_id).toBe("A");
  expect(sent[1].turn_id).toBe("A");
  await waitFor(() => expect(screen.getByTestId("sidebar-work-stop-status")).toHaveTextContent("执行状态已变化，未停止"));
  expect(screen.getByTestId("sidebar-work-stop-status").querySelector("button")).toBeNull();
});

it("populates hydrated items onto earlier maintenance turns in the combined timeline", async () => {
  const maint = { ...turn("maint", 1), session_id: "dream", origin: "dreaming", status: "completed" };
  const calls: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (path) => {
    const s = String(path);
    calls.push(s);
    if (s.includes("/items")) return Response.json(items("details"));
    return Response.json(
      s.includes("before_seq=2") ? view([maint]) : { ...view([turn("other", 2)]), next_cursor: "2" },
    );
  });

  const { result } = run();
  await waitFor(() => expect(result.current.hasEarlier).toBe(true));
  await act(async () => {
    await result.current.loadEarlier();
  });
  await waitFor(() => expect(calls.some((u) => u.includes("/dream/turns/maint/items"))).toBe(true));
  await waitFor(() =>
    expect(result.current.turns[0]).toMatchObject({
      turn_id: "maint",
      items_deferred: false,
      items: [expect.objectContaining({ payload: expect.objectContaining({ text: "details" }) })],
    }),
  );
});

it("backfills child session catalog metadata in separate mode and never falls back to parent runtime", async () => {
  const calls: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (path) => {
    const url = String(path);
    calls.push(url);
    if (url.includes("/sessions/")) return Response.json({ turns: [], next_cursor: null });
    if (url.includes("catalog=separate")) {
      return Response.json({ ...view([]), main_runtime: "dsh", main_runtime_display_name: "Parent runtime" });
    }
    return Response.json({
      ...view([]),
      other_executions: [
        { session_id: "child-id", scope: "worker", title: "Actual child", runtime_display_name: "Child runtime" },
      ],
    });
  });

  mountWork({ sessionId: "child-id" });
  expect(await screen.findByText("Actual child")).toBeInTheDocument();
  expect(await screen.findByText("Child runtime")).toBeInTheDocument();
  expect(screen.queryByText("Parent runtime")).toBeNull();
  expect(calls.some((u) => u.includes("/sessions/child-id/turns"))).toBe(true);
});

it("passes child session title and runtime from source metadata without falling back to parent runtime when catalog lacks entry", async () => {
  vi.mocked(authFetch).mockImplementation(async (path) => {
    const url = String(path);
    if (url.includes("/sessions/")) return Response.json({ turns: [], next_cursor: null });
    return Response.json({ ...view([]), main_runtime: "dsh", main_runtime_display_name: "Parent runtime" });
  });

  mountWork({
    sessionId: "ephemeral-child",
    sessionTitle: "Popover Child Task",
    sessionRuntime: "codex",
  });
  expect(await screen.findByText("Popover Child Task")).toBeInTheDocument();
  expect(await screen.findByText("Codex")).toBeInTheDocument();
  expect(screen.queryByText("Parent runtime")).toBeNull();
});
