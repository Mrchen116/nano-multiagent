import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { renderRouter } from "../../../test/render-router";
import { authFetch } from "../../auth/auth-fetch";
import { IdentityCardPopover, resolveIdentitySubject } from "../components/identity-card-popover";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { ArtifactPanel } from "./artifact-panel";

const desktopMocks = vi.hoisted(() => ({
  isDesktop: false,
  prepareLocalWork: vi.fn(),
  openLocalStream: vi.fn(),
}));

vi.mock("../../auth/auth-fetch", () => ({ authFetch: vi.fn() }));
vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));
vi.mock("../../../desktop/desktop-context", () => ({
  isDesktopClient: () => desktopMocks.isDesktop,
  getDesktopBootContext: () => (desktopMocks.isDesktop ? { storageKey: "solo://local" } : null),
}));
vi.mock("../../../desktop/desktop-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    prepareDesktopLocalWork: (...args: unknown[]) => desktopMocks.prepareLocalWork(...args),
  };
});
vi.mock("../../../desktop/desktop-work-stream", () => ({
  openDesktopLocalWorkStream: (...args: unknown[]) => desktopMocks.openLocalStream(...args),
}));

function makeWorkView(overrides: Record<string, unknown> = {}) {
  return {
    root_agent_id: "pa-1",
    main_session_id: "main-1",
    main_runtime: "claude",
    main_runtime_display_name: null,
    native_trajectory_supported: false,
    revision: 12,
    node_connection_state: "online",
    record_sync_state: "current",
    main_execution: "running",
    latest_main_usage: null,
    other_executions: [
      { session_id: "worker-1", scope: "worker", runtime: "codex", title: "检查登录超时", status: "running", has_work_records: true },
    ],
    turns: [
      {
        session_id: "main-1",
        turn_id: "t1",
        seq: 1,
        status: "running",
        usage: null,
        trigger: { kind: "inbox" },
        model_id: "claude-sonnet",
        started_at: "2026-12-19T03:00:00Z",
        items: [
          {
            item_id: "msg-1",
            seq: 1,
            kind: "message",
            payload: {
              role: "assistant",
              reasoning_content: "先检查测试日志再定位根因",
              text: "正在检查服务端日志，马上定位超时原因。",
            },
          },
          {
            item_id: "tool:c1",
            seq: 2,
            kind: "tool",
            detail_deferred: true,
            execution_links: [{ kind: "child", session_id: "worker-1", title: "检查登录超时" }],
            payload: {
              id: "c1",
              name: "bash",
              status: "completed",
              duration_ms: 820,
              input: { command: "pnpm test" },
              output: "All tests passed",
            },
          },
        ],
        next_items_cursor: null,
      },
    ],
    next_cursor: null,
    ...overrides,
  };
}

function Harness({ openFileOnClick = false }: { openFileOnClick?: boolean }) {
  const ws = useArtifactWorkspace();
  const actor = { type: "agent" as const, id: "pa-1", display_name: "Personal Agent", role: "personal" as const };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({
    actor,
    globalAgentIds: ["pa-1"],
    manageableWorkAgentIds: ["pa-1"],
  });
  return (
    <div>
      {openFileOnClick && (
        <button
          type="button"
          onClick={() =>
            ws.openArtifact({
              kind: "inline_snippet",
              id: "plan-md",
              title: "plan.md",
              language: "markdown",
              content: "# Plan\nShip sidebar work",
            })
          }
        >
          打开文档
        </button>
      )}
      <IdentityCardPopover anchor={anchor} subject={subject} onClose={() => {}} />
      <ArtifactPanel asDrawer={false} availableRowWidth={1280} />
    </div>
  );
}

describe("Sidebar Agent Work & Popover integration", () => {
  beforeEach(() => {
    setLanguage("zh");
    desktopMocks.isDesktop = false;
    desktopMocks.prepareLocalWork.mockReset();
    desktopMocks.openLocalStream.mockReset();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("opens read-only Work tab in sidebar from popover while keeping config links and coexisting with artifact tabs", async () => {
    const viewPayload = makeWorkView();
    const childPage = {
      turns: [
        {
          session_id: "worker-1",
          turn_id: "wt1",
          seq: 1,
          status: "completed",
          usage: null,
          scope: "worker",
          items: [{ item_id: "wm1", seq: 1, kind: "message", payload: { role: "assistant", text: "子执行排查完成。" } }],
          next_items_cursor: null,
        },
      ],
      next_cursor: null,
    };

    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(
          JSON.stringify({
            revision: 1,
            main_session_id: "main-1",
            next_cursor: null,
            latest_tool: null,
            main_execution: "running",
            node_connection_state: "online",
            record_sync_state: "current",
            running_count: 1,
            waiting_permission_count: 0,
            sessions: [],
          }),
        );
      }
      if (url.includes("/sessions/worker-1/turns")) {
        return new Response(JSON.stringify(childPage));
      }
      if (url.includes("/items/tool%3Ac1")) {
        return new Response(
          JSON.stringify({
            item_id: "tool:c1",
            seq: 2,
            kind: "tool",
            payload: { id: "c1", name: "bash", status: "completed", input: { command: "pnpm test --verbose" }, output: "FULL_DETAIL_OK" },
          }),
        );
      }
      return new Response(JSON.stringify(viewPayload));
    });

    renderRouter({
      initialEntries: ["/chat"],
      routes: [
        {
          path: "/chat",
          element: (
            <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}>
              <Harness openFileOnClick />
            </ArtifactWorkspaceProvider>
          ),
        },
      ],
    });

    // Existing config gear & name link stay intact on popover
    expect(screen.getByRole("link", { name: "Agent 配置" })).toHaveAttribute("href", "/settings/agents/pa-1?view=config");
    const openBtn = await screen.findByTestId("identity-card-open-work-sidebar");
    fireEvent.click(openBtn);

    // Sidebar opens with T3 Code–style thinking, tool row, intermediate markdown, and full-work link
    expect(await screen.findByTestId("sidebar-agent-work")).toBeVisible();
    expect(screen.getByText("正在检查服务端日志，马上定位超时原因。")).toBeVisible();
    expect(screen.getByText("思考过程")).toBeVisible();
    expect(screen.getByTestId("sidebar-work-open-full")).toHaveAttribute("href", "/settings/agents/pa-1?view=work");

    // Strictly read-only: no textbox or send button inside sidebar work
    const workPane = screen.getByTestId("sidebar-agent-work");
    expect(workPane.querySelector("input, textarea")).toBeNull();
    expect(screen.getByTestId("sidebar-work-readonly-footer")).toHaveTextContent("只读工作流");

    // Click tool row expands and lazy-loads full detail
    fireEvent.click(screen.getByRole("button", { name: /bash/i }));
    expect(await screen.findByText(/FULL_DETAIL_OK/)).toBeVisible();

    // Drill into sub-execution and return to main
    fireEvent.click(screen.getByRole("button", { name: "检查登录超时" }));
    expect(await screen.findByTestId("sidebar-work-sub-breadcrumb")).toBeVisible();
    expect(await screen.findByText("子执行排查完成。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "主执行" }));
    expect(await screen.findByText("正在检查服务端日志，马上定位超时原因。")).toBeVisible();

    // Coexist with an Artifact file tab
    fireEvent.click(screen.getByRole("button", { name: "打开文档" }));
    expect(screen.getByTestId("artifact-tab-agent_work:pa-1")).toBeVisible();
    expect(screen.getByTestId("artifact-tab-snippet:plan-md")).toBeVisible();
  });

  it("uses Desktop local-direct stream without calling IM work endpoints and handles live deltas + deletion revocation", async () => {
    desktopMocks.isDesktop = true;
    desktopMocks.prepareLocalWork.mockResolvedValue({ mode: "local", ticket: "tk-1", node_id: "node-local" });
    let callbacks: {
      onReady: (snapshot: unknown) => void;
      onEvent: (event: unknown) => void;
    } | null = null;
    const closeSpy = vi.fn();
    desktopMocks.openLocalStream.mockImplementation((opts) => {
      callbacks = opts;
      return { requestTurns: vi.fn(), requestItem: vi.fn(), close: closeSpy };
    });

    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(
          JSON.stringify({
            revision: 1,
            main_session_id: "main-1",
            next_cursor: null,
            latest_tool: null,
            main_execution: "idle",
            node_connection_state: "online",
            record_sync_state: "current",
            running_count: 0,
            waiting_permission_count: 0,
            sessions: [],
          }),
        );
      }
      throw new Error(`Unexpected IM work fetch in local-direct mode: ${url}`);
    });

    renderRouter({
      initialEntries: ["/chat"],
      routes: [
        {
          path: "/chat",
          element: (
            <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}>
              <Harness />
            </ArtifactWorkspaceProvider>
          ),
        },
      ],
    });

    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    await waitFor(() => expect(desktopMocks.openLocalStream).toHaveBeenCalledTimes(1));

    act(() => {
      callbacks!.onReady(makeWorkView({ turns: [] }));
    });
    expect(await screen.findByTestId("sidebar-work-local-badge")).toHaveTextContent("本机直连");

    // Push live reasoning + text deltas directly from local Node
    act(() => {
      callbacks!.onEvent({ kind: "stream", session_id: "main-1", phase: "start" });
      callbacks!.onEvent({ kind: "stream", session_id: "main-1", phase: "reasoning_delta", text: "本地直连思考中" });
      callbacks!.onEvent({ kind: "stream", session_id: "main-1", phase: "text_delta", text: "正在直接输出分析…" });
    });
    expect(await screen.findByText("正在直接输出分析…")).toBeVisible();
    expect(screen.getByText("正在思考…")).toBeVisible();

    // Revocation closes local stream without falling back to IM
    act(() => {
      callbacks!.onEvent({ kind: "revoked", reason: "deleted" });
    });
    expect(await screen.findByText("该助手的执行记录已被删除")).toBeVisible();
    expect(closeSpy).toHaveBeenCalled();
  });

  it("hydrates all deferred IM turns beyond the first 6 and loads >4KiB deferred reasoning items", async () => {
    const deferredTurns = Array.from({ length: 8 }, (_, idx) => ({
      session_id: "main-1", turn_id: `t${idx + 1}`, seq: idx + 1, status: "completed", elapsed_ms: 500,
      usage: null, trigger: { kind: "inbox" }, model_id: "claude-sonnet", started_at: "2026-12-19T03:00:00Z",
      items: [], items_deferred: true, next_items_cursor: null,
    })).reverse();
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null, main_execution: "idle",
          node_connection_state: "online", record_sync_state: "current", running_count: 0, waiting_permission_count: 0, sessions: [],
        }));
      }
      if (url.includes("/items/msg-big")) {
        return new Response(JSON.stringify({
          item_id: "msg-big", seq: 1, kind: "message",
          payload: { role: "assistant", reasoning_content: "FULL_BIG_REASONING_BLOCK", text: "FULL_BIG_TEXT" },
        }));
      }
      const turnMatch = /\/turns\/(t\d+)\/items(\?|$)/.exec(url);
      if (turnMatch) {
        const tid = turnMatch[1]!;
        const items = tid === "t1"
          ? [{ item_id: "msg-big", seq: 1, kind: "message", detail_deferred: true, payload: { role: "assistant" } }]
          : [{ item_id: `m-${tid}`, seq: 1, kind: "message", payload: { role: "assistant", text: `turn-body-${tid}` } }];
        return new Response(JSON.stringify({ items, next_cursor: null }));
      }
      return new Response(JSON.stringify(makeWorkView({ turns: deferredTurns })));
    });
    renderRouter({
      initialEntries: ["/chat"],
      routes: [{ path: "/chat", element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider> }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    expect(await screen.findByText("turn-body-t2")).toBeVisible();
    expect(await screen.findByText("FULL_BIG_TEXT")).toBeVisible();
  });
});
