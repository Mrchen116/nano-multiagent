import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../src/i18n";
import { AgentWorkPanel } from "../src/features/settings/agents/agent-work-panel";
import { WorkItemOmissionHint, WorkTool } from "../src/features/settings/agents/agent-work-presenters";

afterEach(() => {
  setLanguage("en");
  vi.restoreAllMocks();
});

describe("WorkItemOmissionHint, i18n parity & offline->online recovery", () => {
  it("renders Chinese hints with CJK parentheses when language is zh", () => {
    setLanguage("zh");
    render(<WorkItemOmissionHint offlineOmitted truncated originalBytes={65_536} />);
    expect(screen.getByTestId("work-offline-omitted-hint").textContent).toBe(
      "节点当前离线，仅展示轻量预览；节点上线后可查看完整内容",
    );
    expect(screen.getByTestId("work-truncated-hint").textContent).toBe("内容已截断（原大小 64 KB）");
  });

  it("renders English hints with ASCII parentheses (no CJK punctuation) when language is en", () => {
    setLanguage("en");
    render(<WorkItemOmissionHint offlineOmitted truncated originalBytes={65_536} />);
    expect(screen.getByTestId("work-offline-omitted-hint").textContent).toBe(
      "Node is offline. Showing a lightweight preview; full details are available once the node is online.",
    );
    const truncatedText = screen.getByTestId("work-truncated-hint").textContent ?? "";
    expect(truncatedText).toBe("Content truncated (original 64 KB)");
    expect(truncatedText).not.toContain("（");
    expect(truncatedText).not.toContain("）");
  });

  it("places truncation hint at the top of Result section in WorkTool", () => {
    setLanguage("en");
    render(
      <ul>
        <WorkTool
          call={{ id: "c1", name: "bash", status: "completed", input: { command: "cat big.log" }, output: "preview..." }}
          expanded
          offlineOmitted
          truncated
          originalBytes={49_152}
        />
      </ul>,
    );
    const hint = screen.getByTestId("work-truncated-hint");
    expect(screen.getByTestId("work-offline-omitted-hint")).toBeTruthy();
    expect(hint.textContent).toBe("Content truncated (original 48 KB)");
    const pre = hint.parentElement?.querySelector("pre");
    expect(pre).toBeTruthy();
    expect(Boolean(hint.compareDocumentPosition(pre!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it("invalidates skeleton-backed items and detail queries when node transitions offline -> online", async () => {
    setLanguage("zh");
    let online = false;
    let itemsFetchCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const okJson = (body: unknown) =>
          new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        if (url.includes("/im/v1/conversations")) return okJson({ items: [] });
        if (url.includes("/work/sessions/s1/turns/t1/items")) {
          itemsFetchCount += 1;
          return okJson({
            items: [
              {
                item_id: "tool:c1",
                seq: 1,
                kind: "tool",
                revision: 2,
                observed_at: "2026-12-19T00:00:01.000Z",
                offline_detail_omitted: !online ? true : undefined,
                detail_source: online ? "node" : "im_skeleton",
                payload: {
                  call_id: "c1",
                  name: "bash",
                  status: "completed",
                  arguments: { command: "cat log" },
                  summary: online ? "full-authoritative-output" : "skeleton-preview",
                },
              },
            ],
            next_cursor: null,
            revision: 2,
          });
        }
        if (url.includes("/work?")) {
          return okJson({
            root_agent_id: "agent-1",
            main_session_id: "s1",
            main_runtime: "dsh",
            main_execution: "idle",
            node_connection_state: online ? "online" : "offline",
            record_sync_state: online ? "current" : "unknown",
            catalog: "separate",
            timeline: "combined",
            revision: 2,
            latest_main_usage: null,
            turns: [
              {
                session_id: "s1",
                turn_id: "t1",
                seq: 1,
                scope: "global_main",
                origin: "inbox",
                status: "completed",
                started_at: "2026-12-19T00:00:00.000Z",
                finished_at: "2026-12-19T00:00:02.000Z",
                usage: null,
                items: [],
                items_deferred: true,
                next_items_cursor: null,
                tool_count: 1,
              },
            ],
            other_executions: [],
            next_cursor: null,
            next_turn_id: null,
            next_turn_seq: null,
          });
        }
        return okJson({});
      }),
    );

    // IntersectionObserver is not provided by jsdom; trigger immediately so Turn loads its items.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private cb: IntersectionObserverCallback) {}
        observe() {
          this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
        disconnect() {}
      },
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/settings/agents/agent-1?view=work"]}>
          <AgentWorkPanel agentId="agent-1" agentName="Agent 1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(itemsFetchCount).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(screen.getByText("skeleton-preview")).toBeTruthy());

    // Node reconnects -> refetch viewQuery; offline->online effect invalidates items & detail queries.
    online = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["agent-work", "agent-1", "main"] });
    });

    await waitFor(() => expect(screen.getByText("full-authoritative-output")).toBeTruthy());
    expect(invalidateSpy).toHaveBeenCalledWith(
      { queryKey: ["agent-work", "agent-1", "items"] },
      { cancelRefetch: false },
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      { queryKey: ["work-item-detail", "agent-1"] },
      { cancelRefetch: false },
    );
  });
});
