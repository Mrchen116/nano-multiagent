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
