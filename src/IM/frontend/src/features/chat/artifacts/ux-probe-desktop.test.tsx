import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { authFetch } from "../../auth/auth-fetch";
import { useSidebarAgentWork } from "./sidebar-agent-work-stream";

const desktop = vi.hoisted(() => ({ socket: null as any, requestTurns: vi.fn(async () => ({ turns: [], next_cursor: null })) }));

vi.mock("../../../desktop/desktop-context", () => ({
  isDesktopClient: () => true,
  getDesktopBootContext: () => null,
}));
vi.mock("../../../desktop/desktop-api", () => ({
  prepareDesktopLocalWork: async () => ({ mode: "local", ticket: "t" }),
}));
vi.mock("../../../desktop/desktop-work-stream", () => ({
  openDesktopLocalWorkStream: (opts: any) => {
    desktop.socket = opts;
    return {
      close: vi.fn(),
      requestTurns: desktop.requestTurns,
      requestItem: vi.fn(async () => null),
    };
  },
}));
vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));
vi.mock("../../auth/auth-fetch", () => ({ authFetch: vi.fn() }));

beforeEach(() => {
  desktop.socket = null;
  vi.clearAllMocks();
});

const base = {
  root_agent_id: "a",
  main_session_id: "s",
  revision: 1,
  node_connection_state: "online",
  main_execution: "running",
  latest_main_usage: null,
  other_executions: [],
  turns: [],
  next_cursor: "turn-20",
};

async function start() {
  const { result } = renderHook(() => useSidebarAgentWork({ agentId: "a" }));
  await waitFor(() => expect(desktop.socket).toBeTruthy());
  act(() => desktop.socket.onReady(base));
  expect(result.current.transport).toBe("local_direct");
  return result;
}

it("resets local turn cursors when Desktop falls back to IM and paginates with IM numeric before_seq", async () => {
  const paths: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (path) => {
    const url = String(path);
    paths.push(url);
    if (url.includes("before_seq=123")) {
      return Response.json({ ...base, timeline: "combined", catalog: "separate", next_cursor: "80" });
    }
    return Response.json({ ...base, timeline: "combined", catalog: "separate", next_cursor: "123" });
  });

  const result = await start();
  act(() => desktop.socket.onClose(1006, "lost"));
  await waitFor(() => expect(result.current.view?.timeline).toBe("combined"));

  await act(async () => {
    await result.current.loadEarlier();
  });
  expect(paths.at(-1)).toContain("before_seq=123");
  expect(paths.at(-1)).not.toContain("turn-20");

  await act(async () => {
    await result.current.loadEarlier();
  });
  expect(paths.at(-1)).toContain("before_seq=80");
});

it("keeps streaming text isolated per session when multiple sessions interleave", async () => {
  const result = await start();
  const push = (session_id: string, phase: string, text = "") =>
    act(() => desktop.socket.onEvent({ kind: "stream", session_id, phase, text }));

  push("s", "start");
  push("s", "text_delta", "first half ");
  expect(result.current.liveStream?.text).toBe("first half ");

  push("w", "start");
  push("w", "text_delta", "another session");
  expect(result.current.liveStream?.text).toBe("first half ");

  push("s", "text_delta", "second half");
  expect(result.current.liveStream?.text).toBe("first half second half");

  await act(async () => {
    result.current.openSubExecution("w");
  });
  expect(result.current.liveStream?.text).toBe("another session");
});

it("uses sequence cursors on the combined local Desktop timeline", async () => {
  const result = await start();
  act(() => desktop.socket.onReady({ ...base, timeline: "combined", next_cursor: "47" }));
  await act(async () => { await result.current.loadEarlier(); });
  expect(desktop.requestTurns).toHaveBeenCalledWith({ sessionId: "s", beforeSeq: 47, limit: 20 });
});

it.each([true, false])("reloads authorized Dreaming on live switch (new DSH: %s)", async (newDsh) => {
  const result = await start();
  const old = {session_id:"old-dream",turn_id:"1",seq:3,status:"completed",origin:"dreaming",items:[],native_trajectory_supported:!newDsh};
  act(() => desktop.socket.onReady({...base,timeline:"combined",turns:[old]}));
  const emit = (session_id:string,type:string,payload:object,turn_id?:string) =>
    act(() => desktop.socket.onEvent({kind:"journal",events:[{session_id,type,payload,turn_id,seq:9,event_id:type}]}));
  const previous = desktop.socket;
  emit("new","session_registered",{scope:"global_main",supersedes_session_id:"s"});
  await waitFor(() => expect(desktop.socket).not.toBe(previous));
  const main = {session_id:"new",turn_id:"2",seq:7,status:"completed",origin:"inbox",items:[]};
  const switched = {...base,main_session_id:"new",timeline:"combined",turns:[main,old]};
  act(() => desktop.socket.onReady(switched));
  const current = desktop.socket;
  emit("new","session_linked",{maintenance_kind:"dreaming",child_session_id:"new-dream"});
  expect(result.current.view?.other_executions).toEqual([]);
  emit("new-dream","turn_started",{origin:"dreaming"},"3");
  await waitFor(() => expect(desktop.socket).not.toBe(current));
  const dream = {...old,session_id:"new-dream",turn_id:"3",seq:9,status:"running",native_trajectory_supported:newDsh};
  act(() => desktop.socket.onReady({...switched,turns:[dream,main,old]}));
  emit("new-dream","message",{role:"assistant",text:"done"},"3");
  emit("new-dream","turn_end",{status:"completed"},"3");
  expect(result.current.turns.map(t => t.session_id)).toEqual(["old-dream","new","new-dream"]);
  expect(result.current.turns.at(-1)).toMatchObject({native_trajectory_supported:newDsh,status:"completed",items:[{payload:{text:"done"}}]});
});
