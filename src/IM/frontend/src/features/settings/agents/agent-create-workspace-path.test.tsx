import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  verifyRuntimeMock: vi.fn(),
  getNodeCreateStateMock: vi.fn(),
  getNodeApprovalRulesMock: vi.fn(),
  createNodeAgentMock: vi.fn(),
  listNodesMock: vi.fn(),
  listAgentSummariesMock: vi.fn(),
  nodePromptPreviewMock: vi.fn(),
}));

vi.mock("../../../desktop/use-desktop-local-agents", () => ({
  useDesktopLocalNodeId: () => null,
}));

vi.mock("./im-agent-config-api", () => ({
  getNodeCreateState: apiMocks.getNodeCreateStateMock,
  getNodeApprovalRules: apiMocks.getNodeApprovalRulesMock,
  createNodeAgent: apiMocks.createNodeAgentMock,
  verifyRuntime: apiMocks.verifyRuntimeMock,
  listNodes: apiMocks.listNodesMock,
  listAgentSummaries: apiMocks.listAgentSummariesMock,
  nodePromptPreview: apiMocks.nodePromptPreviewMock,
  isConfigApplyPendingError: (error: unknown) =>
    error instanceof Error && error.message.includes("config_apply_pending"),
  getAgentConfigRequestStatus: (error: unknown) => {
    const match = error instanceof Error ? error.message.match(/failed:\s*(\d{3})\b/) : null;
    return match ? Number(match[1]) : null;
  },
  getAgentConfigRequestDetail: (error: unknown) =>
    error instanceof Error ? error.message.split(" failed: ").at(-1) ?? error.message : "request failed",
}));

import { AgentCreatePage } from "./agent-create-page";
import { agentNode } from "../../../test/agent-settings-fixtures";

function mockNodeState(platform?: "win32" | "darwin" | "linux") {
  apiMocks.getNodeCreateStateMock.mockResolvedValue({
    node: agentNode({ last_heartbeat_at: "2026-08-07T00:00:00Z" }),
    capabilities: {
      node_id: "node-1",
      node_name: "Target Node",
      node_status: "online",
      skills: [],
      tools: [],
      model_options: [{ name: "model", provider: "demo" }],
      platform_default_model: "model",
      default_workspace_template:
        platform === "win32" ? "C:\\Users\\Alice\\ws\\{agent_id}" : "/srv/agents/{agent_id}",
      ...(platform ? { desktop_permissions: { platform, available: true } } : {}),
    },
  });
}

function renderCreatePage() {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(
    [
      { path: "/settings/nodes/:nodeId/agents/new", element: <AgentCreatePage /> },
      { path: "/settings/agents/:agentId", element: <p>Agent detail</p> },
    ],
    { initialEntries: ["/settings/nodes/node-1/agents/new"] },
  );
  return render(withDataRouter(queryClient, router));
}

async function fillAndEnterCustomWorkspace(user: ReturnType<typeof userEvent.setup>, path: string) {
  fireEvent.change(await screen.findByLabelText(/^Agent ID/), { target: { value: "ws-agent" } });
  fireEvent.change(screen.getByLabelText(/^Display Name/), { target: { value: "Workspace Agent" } });
  await user.click(screen.getByRole("button", { name: /Change path/i }));
  fireEvent.change(screen.getByLabelText(/^Custom path/), { target: { value: path } });
}

beforeEach(() => {
  apiMocks.verifyRuntimeMock.mockResolvedValue({ status: "verified", ticket: "verified" });
  apiMocks.getNodeApprovalRulesMock.mockResolvedValue({ inherited_approval_rules: "codex" });
  apiMocks.listAgentSummariesMock.mockResolvedValue([]);
  apiMocks.listNodesMock.mockResolvedValue([
    agentNode({ alias: "Target Node", last_heartbeat_at: "2026-08-07T00:00:00Z" }),
  ]);
  mockNodeState();
});

afterEach(() => {
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
});

describe("agent create custom workspace path validation", () => {
  it.each(["C:reports", "\\reports", "reports", "./reports", "../reports", "~/reports"])(
    "blocks submission for invalid path %s with pathAbsolute error (without ~/ claim) and 0 API calls",
    async (badPath) => {
      const user = userEvent.setup();
      renderCreatePage();
      await fillAndEnterCustomWorkspace(user, badPath);
      await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

      const error = await screen.findByText(/Enter a full absolute path on the target node/i);
      expect(error).toBeInTheDocument();
      expect(error.textContent).not.toContain("~/");
      expect(document.getElementById("workspace-create-root")).toHaveFocus();
      expect(apiMocks.createNodeAgentMock).not.toHaveBeenCalled();
    },
  );

  it.each(["C:\\reports", "C:/reports", "\\\\server\\share\\dir", "/Users/me/proj"])(
    "submits valid absolute path %s when target node platform is unknown",
    async (validPath) => {
      const user = userEvent.setup();
      apiMocks.createNodeAgentMock.mockResolvedValueOnce({
        agent_id: "ws-agent",
        workspace_root: validPath,
        workspace_is_default: false,
      });
      renderCreatePage();
      await fillAndEnterCustomWorkspace(user, validPath);
      await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

      await waitFor(() => {
        expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
          "node-1",
          expect.objectContaining({ workspace_root: validPath }),
        );
      });
    },
  );

  it("enforces target Windows platform when desktop_permissions reports win32", async () => {
    const user = userEvent.setup();
    mockNodeState("win32");
    renderCreatePage();
    await fillAndEnterCustomWorkspace(user, "/Users/me/proj");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(/Enter a full absolute path on the target node/i)).toBeInTheDocument();
    expect(apiMocks.createNodeAgentMock).not.toHaveBeenCalled();

    apiMocks.createNodeAgentMock.mockResolvedValueOnce({
      agent_id: "ws-agent",
      workspace_root: "C:\\reports",
      workspace_is_default: false,
    });
    fireEvent.change(screen.getByLabelText(/^Custom path/), { target: { value: "C:\\reports" } });
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));
    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-1",
        expect.objectContaining({ workspace_root: "C:\\reports" }),
      );
    });
  });

  it("maps server workspace_path_invalid rejection to localized inline error", async () => {
    const user = userEvent.setup();
    apiMocks.createNodeAgentMock.mockRejectedValueOnce(
      Object.assign(new Error("raw server message"), { code: "workspace_path_invalid" }),
    );
    renderCreatePage();
    await fillAndEnterCustomWorkspace(user, "/Users/me/proj");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(/Enter a full absolute path on the target node/i)).toBeInTheDocument();
    expect(screen.queryByText(/raw server message/i)).not.toBeInTheDocument();
  });
});
