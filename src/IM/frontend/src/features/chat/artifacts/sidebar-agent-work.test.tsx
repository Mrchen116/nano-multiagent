import { useQueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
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
        turn_id: "t0",
        seq: 1,
        status: "completed",
        elapsed_ms: 94_000,
        usage: null,
        trigger: { kind: "inbox" },
        model_id: "claude-sonnet",
        started_at: "2026-12-19T02:58:00Z",
        items: [
          { item_id: "old-tool", seq: 1, kind: "tool", payload: { id: "o1", name: "bash", status: "completed", input: { command: "git status" }, output: "clean" } },
          { item_id: "old-msg", seq: 2, kind: "message", payload: { role: "assistant", text: "上一轮结论：工作区干净。" } },
        ],
        next_items_cursor: null,
      },
      {
        session_id: "main-1",
        turn_id: "t1",
        seq: 2,
        status: "running",
        elapsed_ms: 12_000,
        usage: null,
        trigger: { kind: "inbox" },
        model_id: "claude-sonnet",
        started_at: "2026-12-19T03:00:00Z",
        items: [
          {
            item_id: "tool:inbox1",
            seq: 1,
            kind: "tool",
            payload: { id: "in1", name: "inbox", status: "completed", duration_ms: 48, input: { action: "read", target: "c_jqhq3e" }, output: "ok" },
          },
          {
            item_id: "msg-1",
            seq: 2,
            kind: "message",
            payload: {
              role: "assistant",
              reasoning_content: "先检查测试日志再定位根因",
              text: "正在检查服务端日志，马上定位超时原因。",
            },
          },
          {
            item_id: "tool:c1",
            seq: 3,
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

function Harness({ openFileOnClick = false, manageable = true, seedConversations }: { openFileOnClick?: boolean; manageable?: boolean; seedConversations?: unknown[] }) {
  const ws = useArtifactWorkspace();
  const qc = useQueryClient();
  useEffect(() => {
    qc.setQueryData(
      ["chat", "conversations"],
      seedConversations ?? [{ id: "c_jqhq3e", type: "direct", title: "Personal Agent", participants: [] }],
    );
  }, [qc, seedConversations]);

  const actor = { type: "agent" as const, id: "pa-1", display_name: "Personal Agent", role: manageable ? ("personal" as const) : undefined };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({
    actor,
    globalAgentIds: ["pa-1"],
    manageableWorkAgentIds: manageable ? ["pa-1"] : [],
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

  it.each([false, true])("supports folding, owner Stop, sub-executions and files (observer=%s)", async (observer) => {
    const viewPayload = makeWorkView();
    const cancelCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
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

    vi.mocked(authFetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null,
          main_execution: "running", node_connection_state: "online", record_sync_state: "current",
          running_count: 1, waiting_permission_count: 0, sessions: [],
        }));
      }
      if (url.endsWith("/work/cancel") && init?.method === "POST") {
        cancelCalls.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ status: "stopped", paused: 1 }));
      }
      if (url.includes("/sessions/worker-1/turns")) return new Response(JSON.stringify(childPage));
      if (url.includes("/items/tool%3Ac1")) {
        return new Response(JSON.stringify({
          item_id: "tool:c1", seq: 3, kind: "tool",
          payload: { id: "c1", name: "bash", status: "completed", input: { command: "pnpm test --verbose" }, output: "FULL_DETAIL_OK" },
        }));
      }
      return new Response(JSON.stringify(viewPayload));
    });

    renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}
            activeConversation={observer ? { id: "c1", type: "direct", is_observer: true, can_write: false } as never : undefined}>
            <Harness openFileOnClick />
          </ArtifactWorkspaceProvider>
        ),
      }],
    });

    expect(screen.getByRole("link", { name: "Agent 配置" })).toHaveAttribute("href", "/settings/agents/pa-1?view=config");
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));

    expect(await screen.findByTestId("sidebar-agent-work")).toBeVisible();
    // Level 1: older turn starts collapsed with duration while final prose stays visible; latest running turn is expanded
    expect(screen.getByText("工作了 1 分 34 秒")).toBeVisible();
    expect(screen.getByText("上一轮结论：工作区干净。")).toBeVisible();
    expect(screen.queryByText("git status")).not.toBeInTheDocument();
    // Humanized conversation title resolved from React Query cache instead of raw c_jqhq3e
    expect(screen.getByText("读取消息")).toBeVisible();
    expect(screen.queryByText("c_jqhq3e")).not.toBeInTheDocument();
    // Level 1b: group summary line collapses/expands grouped items
    const groupToggle = screen.getByTestId("sidebar-work-group-toggle");
    expect(groupToggle).toHaveTextContent("读取 1 项");
    // Level 2: flat thinking row preview expands inline to "已思考"
    fireEvent.click(screen.getByRole("button", { name: /先检查测试日志再定位根因/ }));
    expect(screen.getByText("已思考")).toBeVisible();
    expect(screen.getByText("正在检查服务端日志，马上定位超时原因。")).toBeVisible();
    expect(screen.getByTestId("sidebar-work-open-full")).toHaveAttribute("href", "/settings/agents/pa-1?view=work");

    // Strictly read-only stream input: no textbox or send button inside sidebar work;
    // Owner with active Stop button sees live green dot + "实时工作流" (not contradictory "只读工作流")
    const workPane = screen.getByTestId("sidebar-agent-work");
    expect(workPane.querySelector("input, textarea")).toBeNull();
    expect(screen.getByTestId("sidebar-work-readonly-footer")).toHaveTextContent("实时工作流");
    expect(screen.getByTestId("sidebar-work-live-dot")).toBeVisible();

    // Owner sees Stop button -> confirm dialog -> POST /work/cancel
    fireEvent.click(screen.getByTestId("sidebar-work-stop-btn"));
    expect(await screen.findByTestId("sidebar-work-stop-dialog")).toBeVisible();
    fireEvent.click(screen.getByTestId("sidebar-work-confirm-stop"));
    await waitFor(() => expect(cancelCalls).toHaveLength(1));
    expect(cancelCalls[0]!.body).toMatchObject({ session_id: "main-1", turn_id: "t1" });
    expect(await screen.findByTestId("sidebar-work-stop-status")).toHaveTextContent("本轮已停止");

    // Tool row expands and lazy-loads full detail
    fireEvent.click(screen.getByRole("button", { name: /bash/i }));
    expect(await screen.findByText(/FULL_DETAIL_OK/)).toBeVisible();

    // Drill into sub-execution (Stop button hides for child sessions) and return to main
    fireEvent.click(screen.getByRole("button", { name: "检查登录超时" }));
    expect(await screen.findByTestId("sidebar-work-sub-breadcrumb")).toBeVisible();
    expect(screen.queryByTestId("sidebar-work-stop-btn")).not.toBeInTheDocument();
    expect(await screen.findByText("子执行排查完成。")).toBeVisible();
    if (observer) expect(screen.getByTestId("sidebar-work-readonly-footer")).not.toHaveTextContent("发言");
    fireEvent.click(screen.getByRole("button", { name: "主执行" }));
    expect(await screen.findByText("正在检查服务端日志，马上定位超时原因。")).toBeVisible();

    // Coexist with an Artifact file tab
    fireEvent.click(screen.getByRole("button", { name: "打开文档" }));
    expect(screen.getByTestId("artifact-tab-agent_work:pa-1")).toBeVisible();
    expect(screen.getByTestId("artifact-tab-snippet:plan-md")).toBeVisible();
  });

  it("hides the Stop button for non-owners who can only view Work", async () => {
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null,
          main_execution: "running", node_connection_state: "online", record_sync_state: "current",
          running_count: 1, waiting_permission_count: 0, sessions: [],
        }));
      }
      return new Response(JSON.stringify(makeWorkView({
        turns: [
          ...makeWorkView().turns,
          { session_id: "main-1", turn_id: "t2", seq: 3, status: "interrupted", elapsed_ms: 4800, usage: null, items: [], next_items_cursor: null },
        ],
      })));
    });

    renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness manageable={false} /></ArtifactWorkspaceProvider>,
      }],
    });

    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    expect(await screen.findByTestId("sidebar-agent-work")).toBeVisible();
    expect(screen.queryByTestId("sidebar-work-stop-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sidebar-work-live-dot")).not.toBeInTheDocument();
    expect(screen.getByTestId("sidebar-work-readonly-footer")).toHaveTextContent("只读工作流");
    expect(screen.getByTestId("sidebar-work-turn-status")).toHaveTextContent("已中断");
  });

  it("uses Desktop local-direct stream without calling IM work endpoints and handles live deltas + deletion revocation", async () => {
    desktopMocks.isDesktop = true;
    desktopMocks.prepareLocalWork.mockResolvedValue({ mode: "local", ticket: "tk-1", node_id: "node-local" });
    let callbacks: { onReady: (snapshot: unknown) => void; onEvent: (event: unknown) => void } | null = null;
    const closeSpy = vi.fn();
    desktopMocks.openLocalStream.mockImplementation((opts) => {
      callbacks = opts;
      return { requestTurns: vi.fn(), requestItem: vi.fn(), close: closeSpy };
    });

    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null,
          main_execution: "idle", node_connection_state: "online", record_sync_state: "current",
          running_count: 0, waiting_permission_count: 0, sessions: [],
        }));
      }
      throw new Error(`Unexpected IM work fetch in local-direct mode: ${url}`);
    });

    renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider>,
      }],
    });

    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    await waitFor(() => expect(desktopMocks.openLocalStream).toHaveBeenCalledTimes(1));

    act(() => { callbacks!.onReady(makeWorkView({ turns: [] })); });
    expect(await screen.findByTestId("sidebar-work-local-badge")).toHaveTextContent("本机直连");

    act(() => {
      callbacks!.onEvent({ kind: "stream", session_id: "main-1", phase: "start" });
      callbacks!.onEvent({ kind: "stream", session_id: "main-1", phase: "reasoning_delta", text: "本地直连思考中" });
      callbacks!.onEvent({ kind: "stream", session_id: "main-1", phase: "text_delta", text: "正在直接输出分析…" });
    });
    expect(await screen.findByText("正在直接输出分析…")).toBeVisible();
    expect(screen.getByText(/正在思考…/)).toBeVisible();

    act(() => { callbacks!.onEvent({ kind: "revoked", reason: "deleted" }); });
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

  it("renders DSH Dreaming stage header, inline tool/reasoning/repair feedback details, and trajectory link", async () => {
    const dreamingTurns = [
      {
        session_id: "dreaming-consolidate-1",
        turn_id: "dream-1",
        seq: 2,
        status: "failed",
        origin: "dreaming",
        maintenance_stage: "consolidate",
        tool_count: 1,
        model_request_state: "requested",
        model_id: "gpt-5",
        usage: { total_tokens: 240 },
        started_at: "2026-12-19T03:00:00Z",
        items_deferred: false,
        next_items_cursor: null,
        items: [
          {
            item_id: "m1",
            seq: 1,
            kind: "message",
            payload: { role: "assistant", reasoning_content: "Inspecting git status before commit", text: "Checking repository state." },
          },
          {
            item_id: "tool:t1",
            seq: 2,
            kind: "tool",
            payload: { id: "t1", name: "read", status: "completed", input: { file_path: "MEMORY.md" }, output: "# Memory" },
          },
          {
            item_id: "git-1",
            seq: 3,
            kind: "message",
            payload: { role: "system", source_kind: "dreaming-git-status", text: "Repair attempt 1 of 3: scratch/new.txt untracked" },
          },
          {
            item_id: "receipt",
            seq: 4,
            kind: "message",
            payload: { role: "assistant", source_kind: "host_receipt", text: "Dreaming failed after 3 repairs." },
          },
        ],
      },
      {
        session_id: "dreaming-extract-1",
        turn_id: "dream-0",
        seq: 1,
        status: "completed",
        origin: "dreaming",
        maintenance_stage: "extract",
        tool_count: 0,
        model_request_state: "none",
        usage: null,
        started_at: "2026-12-19T02:55:00Z",
        items_deferred: false,
        next_items_cursor: null,
        items: [],
      },
    ];
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 2, main_session_id: "main-1", next_cursor: null, latest_tool: null, main_execution: "idle",
          node_connection_state: "online", record_sync_state: "current", running_count: 0, waiting_permission_count: 0, sessions: [],
        }));
      }
      return new Response(JSON.stringify(makeWorkView({
        main_runtime: "dsh",
        native_trajectory_supported: true,
        timeline: "combined",
        turns: dreamingTurns.map(turn => ({...turn, native_trajectory_supported: turn.session_id === "dreaming-extract-1"})),
      })));
    });
    renderRouter({
      initialEntries: ["/chat"],
      routes: [{ path: "/chat", element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider> }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    expect(await screen.findByText("Dreaming · 整合长期记忆")).toBeVisible();
    expect(screen.getByText("Dreaming · 提取任务摘要")).toBeVisible();
    expect(screen.getByText("1 次工具")).toBeVisible();
    expect(screen.getByText("240 tok")).toBeVisible();
    expect(screen.getByText("未发起模型请求")).toBeVisible();
    expect(screen.getByText("无 token 消耗")).toBeVisible();
    expect(screen.getByTestId("sidebar-work-reasoning")).toBeVisible();
    expect(screen.getByTestId("sidebar-work-tool-row")).toBeVisible();
    expect(screen.getByTestId("sidebar-work-dreaming-feedback")).toHaveTextContent("Repair attempt 1 of 3: scratch/new.txt untracked");
    expect(screen.getByTestId("sidebar-work-host-receipt-label")).toHaveTextContent("结果回执");
    expect(screen.getByText("Dreaming failed after 3 repairs.")).toBeVisible();
    const traceLinks = screen.getAllByRole("link", { name: /查看 Dreaming 轨迹/ });
    expect(traceLinks[0]).toHaveAttribute("href", "/settings/agents/pa-1?view=work&work_view=trajectory&execution=dreaming-extract-1");
    expect(traceLinks).toHaveLength(1);
  });

  it("hides the Dreaming trace link in sidebar for external CLI agents while keeping inline details", async () => {
    const dreamingTurn = {
      session_id: "dreaming-cli-1",
      turn_id: "dream-cli-1",
      seq: 1,
      status: "failed",
      origin: "dreaming",
      maintenance_stage: "consolidate",
      tool_count: 1,
      model_request_state: "requested",
      model_id: "gpt-5-codex",
      usage: { total_tokens: 180 },
      started_at: "2026-12-19T03:00:00Z",
      items_deferred: false,
      next_items_cursor: null,
      items: [
        { item_id: "tool:c1", seq: 1, kind: "tool", payload: { id: "c1", name: "bash", status: "completed", input: { command: "git status" }, output: "dirty" } },
        { item_id: "notice-1", seq: 2, kind: "message", payload: { role: "system", text: "Validation failed after 3 repairs." } },
        { item_id: "receipt", seq: 3, kind: "message", payload: { role: "assistant", source_kind: "host_receipt", text: "CLI Dreaming failed." } },
      ],
    };
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null, main_execution: "idle",
          node_connection_state: "online", record_sync_state: "current", running_count: 0, waiting_permission_count: 0, sessions: [],
        }));
      }
      return new Response(JSON.stringify(makeWorkView({
        main_runtime: "codex",
        native_trajectory_supported: false,
        timeline: "combined",
        turns: [dreamingTurn],
      })));
    });
    renderRouter({
      initialEntries: ["/chat"],
      routes: [{ path: "/chat", element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider> }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    expect(await screen.findByText("Dreaming · 整合长期记忆")).toBeVisible();
    expect(screen.queryByRole("link", { name: /查看 Dreaming 轨迹/ })).toBeNull();
    expect(screen.getByTestId("sidebar-work-tool-row")).toBeVisible();
    expect(screen.getByTestId("sidebar-work-system-notice")).toHaveTextContent("Validation failed after 3 repairs.");
    expect(screen.getByText("CLI Dreaming failed.")).toBeVisible();
  });

  it("fails closed when native_trajectory_supported is omitted and hydrates deferred dreaming-git-status feedback", async () => {
    const dreamingTurn = {
      session_id: "dreaming-deferred-1",
      turn_id: "dream-def-1",
      seq: 1,
      status: "failed",
      origin: "dreaming",
      maintenance_stage: "consolidate",
      tool_count: 1,
      model_request_state: "requested",
      model_id: "gpt-5",
      usage: { total_tokens: 90 },
      started_at: "2026-12-19T03:00:00Z",
      items_deferred: false,
      next_items_cursor: null,
      items: [
        { item_id: "git-big", seq: 1, kind: "message", detail_deferred: true, payload: { role: "system", source_kind: "dreaming-git-status" } },
      ],
    };
    const newerTurn = {
      session_id: "main-1",
      turn_id: "main-after",
      seq: 2,
      status: "completed",
      usage: null,
      items: [{ item_id: "m1", seq: 1, kind: "message", payload: { role: "assistant", text: "Later foreground turn" } }],
      next_items_cursor: null,
    };
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 2, main_session_id: "main-1", next_cursor: null, latest_tool: null, main_execution: "idle",
          node_connection_state: "online", record_sync_state: "current", running_count: 0, waiting_permission_count: 0, sessions: [],
        }));
      }
      if (url.includes("/items/git-big")) {
        return new Response(JSON.stringify({
          item_id: "git-big", seq: 1, kind: "message",
          payload: { role: "system", source_kind: "dreaming-git-status", text: "Repair attempt 3 of 3: HYDRATED_GIT_ISSUE" },
        }));
      }
      const viewData = makeWorkView({ main_runtime: "dsh", timeline: "combined", turns: [newerTurn, dreamingTurn] });
      delete (viewData as { native_trajectory_supported?: boolean }).native_trajectory_supported;
      return new Response(JSON.stringify(viewData));
    });
    renderRouter({
      initialEntries: ["/chat"],
      routes: [{ path: "/chat", element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider> }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    expect(await screen.findByText("Dreaming · 整合长期记忆")).toBeVisible();
    expect(screen.queryByRole("link", { name: /查看 Dreaming 轨迹/ })).toBeNull();
    // Non-latest historical Dreaming turn defaults open and hydrates deferred feedback text.
    expect(await screen.findByTestId("sidebar-work-dreaming-feedback")).toHaveTextContent("Repair attempt 3 of 3: HYDRATED_GIT_ISSUE");
  });

  it("uses warn dot instead of working dot when degraded+running and hides degraded banner when disabled", async () => {
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null, main_execution: "running",
          node_connection_state: "online", record_sync_state: "current", running_count: 0, waiting_permission_count: 0, sessions: [],
          health: { state: "degraded", failure_category: "network_error" },
        }));
      }
      return new Response(JSON.stringify(makeWorkView({
        main_execution: "running",
        health: { state: "degraded", failure_category: "network_error" },
      })));
    });
    const first = renderRouter({
      initialEntries: ["/chat"],
      routes: [{ path: "/chat", element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider> }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    const pane = await screen.findByTestId("sidebar-agent-work");
    const dot = pane.querySelector(".saw-status-dot");
    expect(dot).toHaveClass("is-warn");
    expect(dot).not.toHaveClass("is-working");
    expect(screen.getByText(/该助手当前存在运行异常/)).toBeVisible();
    first.unmount();

    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 2, main_session_id: "main-1", next_cursor: null, latest_tool: null, main_execution: "idle",
          node_connection_state: "online", record_sync_state: "current", running_count: 0, waiting_permission_count: 0, sessions: [],
          lifecycle_disabled: true, health: { state: "degraded", failure_category: "network_error" },
        }));
      }
      return new Response(JSON.stringify(makeWorkView({
        main_execution: "idle",
        lifecycle_disabled: true,
        health: { state: "degraded", failure_category: "network_error" },
      })));
    });
    renderRouter({
      initialEntries: ["/chat"],
      routes: [{ path: "/chat", element: <ArtifactWorkspaceProvider conversationId="c1" inventory={[]}><Harness /></ArtifactWorkspaceProvider> }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    await screen.findByTestId("sidebar-agent-work");
    expect(screen.queryByText(/该助手当前存在运行异常/)).toBeNull();
  });

  it("distinguishes left-pane 1:1 DM vs group chat, non-owner visitor, and historical pending approvals (R2-R1)", async () => {
    const ownerDmConv = {
      id: "dm-pa-1",
      type: "direct",
      direct_kind: "user-agent",
      title: "阿星",
      participants: [
        { type: "user", id: "user-1", user_id: "user-1", display_name: "You" },
        { type: "agent", id: "pa-1", display_name: "阿星" },
      ],
    };
    const groupConv = {
      id: "grp-1",
      type: "group",
      direct_kind: null,
      title: "产品研发群",
      participants: [
        { type: "user", id: "user-1", user_id: "user-1", display_name: "You" },
        { type: "agent", id: "pa-1", display_name: "阿星" },
      ],
    };

    const makePermView = (turnStatus: string, nodeState: "online" | "offline" = "online") =>
      makeWorkView({
        node_connection_state: nodeState,
        main_execution: turnStatus === "waiting_permission" ? "waiting_permission" : "idle",
        turns: [
          {
            session_id: "main-1",
            turn_id: "t-perm",
            seq: 1,
            status: turnStatus,
            elapsed_ms: 1200,
            usage: null,
            next_items_cursor: null,
            items: [
              {
                item_id: "perm:1",
                seq: 1,
                kind: "permission",
                payload: { tool_name: "bash", status: "pending" },
              },
            ],
          },
        ],
      });

    // 1. Active pending in Owner's group chat -> cross-chat copy + "去私聊处理 →" jump
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null,
          main_execution: "waiting_permission", node_connection_state: "online", record_sync_state: "current",
          running_count: 1, waiting_permission_count: 1, sessions: [],
        }));
      }
      return new Response(JSON.stringify(makePermView("waiting_permission")));
    });

    const onNav = vi.fn();
    const { unmount } = renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider
            conversationId="grp-1"
            activeConversation={groupConv as never}
            onNavigateConversation={onNav}
            inventory={[]}
          >
            <Harness manageable seedConversations={[ownerDmConv, groupConv]} />
          </ArtifactWorkspaceProvider>
        ),
      }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    const notice1 = await screen.findByTestId("sidebar-work-permission-readonly");
    expect(notice1).toHaveClass("saw-readonly-notice--pending");
    expect(notice1).toHaveTextContent(/1:1 私聊处理/);
    fireEvent.click(screen.getByTestId("sidebar-work-permission-go-dm"));
    expect(onNav).toHaveBeenCalledWith("dm-pa-1");
    unmount();

    // 2. Active pending when left pane IS Owner's 1:1 DM -> "请在左侧聊天处理", no DM jump button
    const second = renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider
            conversationId="dm-pa-1"
            activeConversation={ownerDmConv as never}
            onNavigateConversation={onNav}
            inventory={[]}
          >
            <Harness manageable seedConversations={[ownerDmConv, groupConv]} />
          </ArtifactWorkspaceProvider>
        ),
      }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    const notice2 = await screen.findByTestId("sidebar-work-permission-readonly");
    expect(notice2).toHaveTextContent(/请在左侧聊天处理/);
    expect(screen.queryByTestId("sidebar-work-permission-go-dm")).not.toBeInTheDocument();
    second.unmount();

    // 3. Active pending for non-Owner visitor -> "等待管理者审批：bash（将由助手管理者在其私聊处理）"
    const third = renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider
            conversationId="grp-1"
            activeConversation={groupConv as never}
            inventory={[]}
          >
            <Harness manageable={false} seedConversations={[ownerDmConv, groupConv]} />
          </ArtifactWorkspaceProvider>
        ),
      }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    const notice3 = await screen.findByTestId("sidebar-work-permission-readonly");
    expect(notice3).toHaveTextContent(/等待管理者审批 · 申请执行命令.*（将由助手管理者在其私聊处理）/);
    expect(screen.queryByTestId("sidebar-work-permission-go-dm")).not.toBeInTheDocument();
    third.unmount();

    // 3b. Non-owner in a 1:1 DM with a public global agent must NOT be told to respond in left chat (F1)
    const thirdB = renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider
            conversationId="dm-owner-agent"
            activeConversation={ownerDmConv as never}
            inventory={[]}
          >
            <Harness manageable={false} seedConversations={[ownerDmConv, groupConv]} />
          </ArtifactWorkspaceProvider>
        ),
      }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    const notice3b = await screen.findByTestId("sidebar-work-permission-readonly");
    expect(notice3b).toHaveTextContent(/等待管理者审批 · 申请执行命令.*（将由助手管理者在其私聊处理）/);
    expect(notice3b).not.toHaveTextContent(/请在左侧聊天处理/);
    expect(screen.queryByTestId("sidebar-work-permission-go-dm")).not.toBeInTheDocument();
    thirdB.unmount();

    // 4. Historical completed turn with residual `pending` (R2-R1) -> neutral, no amber, no DM jump
    vi.mocked(authFetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/work/activity")) {
        return new Response(JSON.stringify({
          revision: 1, main_session_id: "main-1", next_cursor: null, latest_tool: null,
          main_execution: "idle", node_connection_state: "online", record_sync_state: "current",
          running_count: 0, waiting_permission_count: 0, sessions: [],
        }));
      }
      return new Response(JSON.stringify(makePermView("completed")));
    });
    const fourth = renderRouter({
      initialEntries: ["/chat"],
      routes: [{
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider
            conversationId="grp-1"
            activeConversation={groupConv as never}
            onNavigateConversation={onNav}
            inventory={[]}
          >
            <Harness manageable seedConversations={[ownerDmConv, groupConv]} />
          </ArtifactWorkspaceProvider>
        ),
      }],
    });
    fireEvent.click(await screen.findByTestId("identity-card-open-work-sidebar"));
    const notice4 = await screen.findByTestId("sidebar-work-permission-readonly");
    expect(notice4).not.toHaveClass("saw-readonly-notice--pending");
    expect(notice4).toHaveTextContent(/历史未结算审批 · 申请执行命令/);
    expect(screen.queryByTestId("sidebar-work-permission-go-dm")).not.toBeInTheDocument();
    fourth.unmount();
  });
});
