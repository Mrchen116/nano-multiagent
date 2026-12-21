import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authFetch } from "../features/auth/auth-fetch";
import { useAuthStore } from "../features/auth/auth-store";
import {
  ArtifactWorkspaceProvider,
  useArtifactWorkspace,
} from "../features/chat/artifacts/artifact-context";
import { ToolDetailBody } from "../features/chat/components/tool-detail-renderers";
import { setLanguage } from "../i18n";
import { createTestQueryClient } from "../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../test/render-router";
import * as desktopApi from "./desktop-api";
import { setDesktopBootContextForTest } from "./desktop-context";
import { WorkspaceAgentContext } from "./use-desktop-local-agents";
import { DesktopWorkspaceFileLink, WorkspacePathLink } from "./workspace-path-actions";

function ActiveArtifactInspector() {
  const ws = useArtifactWorkspace();
  return (
    <div data-testid="artifact-inspector">
      <span data-testid="artifact-tab-count">{ws.tabs.length}</span>
      <span data-testid="artifact-active-title">{ws.activeTab?.title ?? "none"}</span>
    </div>
  );
}

describe("Desktop offline-capable workspace authFetch & zero-button path UX", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage("zh");
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("allows pure-local Desktop workspace & inspect requests in offline_cached mode while blocking remote/admin routes", async () => {
    useAuthStore.setState({
      user: TEST_AUTH_USER,
      accessToken: null,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      hydrated: true,
    });

    const seen: { url: string; auth: string | null }[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(input), auth: headers.get("Authorization") });
      return Response.json({ ok: true });
    }) as typeof fetch;

    for (const allowedPath of [
      "/desktop/v1/local-node/inspect",
      "/desktop/v1/workspace/open",
      "/desktop/v1/workspace/file-meta",
      "/desktop/v1/workspace/file-read",
    ]) {
      const res = await authFetch(allowedPath, { method: allowedPath.endsWith("inspect") ? "GET" : "POST" });
      expect(res.status).toBe(200);
    }
    expect(seen).toHaveLength(4);
    expect(seen.every(item => item.auth === null)).toBe(true);

    // Non-allowlisted Desktop and IM endpoints remain short-circuited to synthetic 503 while offline.
    const blockedDesktop = await authFetch("/desktop/v1/local-node/config", { method: "POST" });
    expect(blockedDesktop.status).toBe(503);
    const blockedIm = await authFetch("/im/v1/conversations");
    expect(blockedIm.status).toBe(503);
    expect(seen).toHaveLength(4);
  });

  it("opens Artifact Workspace directly in offline_cached mode with zero extra buttons/icons and preserves tabs across reconnect", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      storageKey: "https://im.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.setState({
      user: TEST_AUTH_USER,
      accessToken: null,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      hydrated: true,
    });
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/local-node/inspect") {
        return Response.json({
          ownership: "managed_online",
          node_name: "MacBook",
          agents: [{ agent_id: "local-agent", display_name: "Local Assistant", workspace_root: "/ws" }],
        });
      }
      return new Response("offline", { status: 503 });
    }) as typeof fetch;

    const parentToggle = vi.fn();
    const qc = createTestQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <WorkspaceAgentContext.Provider value="local-agent">
            <div data-testid="chat-link-box">
              <DesktopWorkspaceFileLink href="file:///ws/docs/plan.md">plan.md</DesktopWorkspaceFileLink>
            </div>
            <div data-testid="tool-card-box" onClick={parentToggle}>
              <ToolDetailBody
                call={{
                  id: "tc-read",
                  name: "read",
                  status: "completed",
                  input: {},
                  detail: { path: "src/app.tsx", total_lines: 40, offset: 1, limit: 20 },
                }}
              />
            </div>
            <ActiveArtifactInspector />
          </WorkspaceAgentContext.Provider>
        </ArtifactWorkspaceProvider>
      </QueryClientProvider>,
    );

    const chatBox = screen.getByTestId("chat-link-box");
    const fileAnchor = await within(chatBox).findByRole("link", { name: "plan.md" });
    expect(within(chatBox).queryByRole("button")).toBeNull();

    const toolBox = screen.getByTestId("tool-card-box");
    const pathBtn = await within(toolBox).findByRole("button", { name: "src/app.tsx" });
    expect(within(toolBox).getAllByRole("button")).toHaveLength(1);
    expect(pathBtn.querySelector("svg")).toBeNull();
    // Metadata suffix stays outside the clickable link button (R1-R1).
    expect(toolBox).toHaveTextContent("src/app.tsx ·");

    await user.click(fileAnchor);
    expect(screen.getByTestId("artifact-tab-count")).toHaveTextContent("1");
    expect(screen.getByTestId("artifact-active-title")).toHaveTextContent("plan.md");

    await user.click(pathBtn);
    expect(parentToggle).not.toHaveBeenCalled();
    expect(screen.getByTestId("artifact-tab-count")).toHaveTextContent("2");
    expect(screen.getByTestId("artifact-active-title")).toHaveTextContent("app.tsx");

    // Reconnecting online with the same user keeps open workspace tabs intact.
    act(() => {
      useAuthStore.setState({
        user: TEST_AUTH_USER,
        accessToken: TEST_ACCESS_TOKEN,
        sessionMode: "online",
        offlineRecovering: false,
      });
    });
    expect(screen.getByTestId("artifact-tab-count")).toHaveTextContent("2");

    // Signing out immediately wipes open workspace tabs.
    act(() => {
      useAuthStore.setState({
        user: null,
        accessToken: null,
        sessionMode: "signed_out",
        offlineRecovering: false,
      });
    });
    await waitFor(() => expect(screen.getByTestId("artifact-tab-count")).toHaveTextContent("0"));
  });

  it("renders plain non-clickable text on Web/remote Agents and falls back to OS open/reveal in standalone views", async () => {
    const user = userEvent.setup();
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopWorkspacePath")
      .mockResolvedValueOnce({ ok: true, resolved_path: "/ws/notes.md", is_directory: false })
      .mockRejectedValueOnce(new desktopApi.DesktopApiError(404, "missing", "path_not_found"));

    // Web client (no Desktop boot context): plain code element, zero buttons.
    const qc = createTestQueryClient();
    const { unmount } = render(
      <QueryClientProvider client={qc}>
        <WorkspaceAgentContext.Provider value="local-agent">
          <div data-testid="web-box">
            <WorkspacePathLink path="notes.md" code />
          </div>
        </WorkspaceAgentContext.Provider>
      </QueryClientProvider>,
    );
    expect(within(screen.getByTestId("web-box")).queryByRole("button")).toBeNull();
    expect(screen.getByTestId("web-box").querySelector("code")).toHaveTextContent("notes.md");
    unmount();

    // Desktop standalone view (no ArtifactWorkspaceProvider): calls open/reveal and surfaces inline alert on error.
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "darwin-arm64" });
    useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, sessionMode: "online", hydrated: true });
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        ownership: "managed_online",
        node_name: "MacBook",
        agents: [{ agent_id: "local-agent", display_name: "Local", workspace_root: "/ws" }],
      }),
    ) as typeof fetch;

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WorkspaceAgentContext.Provider value="local-agent">
          <WorkspacePathLink path="notes.md" code />
          <WorkspacePathLink path="scripts/deploy.sh" code />
          <WorkspacePathLink path="remote.md" agentId="remote-agent" code />
        </WorkspaceAgentContext.Provider>
      </QueryClientProvider>,
    );

    const mdBtn = await screen.findByRole("button", { name: "notes.md" });
    const shBtn = screen.getByRole("button", { name: "scripts/deploy.sh" });
    expect(screen.queryByRole("button", { name: "remote.md" })).toBeNull();

    await user.click(mdBtn);
    expect(openSpy).toHaveBeenCalledWith({ agent_id: "local-agent", path: "notes.md", action: "open" });

    await user.click(shBtn);
    expect(openSpy).toHaveBeenCalledWith({ agent_id: "local-agent", path: "scripts/deploy.sh", action: "reveal" });
    expect(await screen.findByRole("alert")).toHaveTextContent("本机未找到该文件");
  });
});
