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

function renderCreatePage() {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(
    [
      {
        path: "/settings/nodes/:nodeId/agents/new",
        element: <AgentCreatePage />,
      },
      { path: "/settings/agents/:agentId", element: <p>Agent detail</p> },
    ],
    { initialEntries: ["/settings/nodes/node-1/agents/new"] },
  );
  return render(withDataRouter(queryClient, router));
}

beforeEach(() => {
  apiMocks.verifyRuntimeMock.mockResolvedValue({status:"verified",ticket:"verified"});
  apiMocks.getNodeApprovalRulesMock.mockResolvedValue({inherited_approval_rules: "codex"});
  apiMocks.listAgentSummariesMock.mockResolvedValue([]);
  apiMocks.listNodesMock.mockResolvedValue([
    agentNode({ alias: "MacBook", last_heartbeat_at: "2026-08-07T00:00:00Z" }),
  ]);
  apiMocks.getNodeCreateStateMock.mockResolvedValue({
    node: agentNode({ last_heartbeat_at: "2026-08-07T00:00:00Z" }),
    capabilities: {
      node_id: "node-1",
      node_name: "MacBook",
      node_status: "online",
      skills: [],
      tools: [],
      model_options: [{name:'model',provider:'demo'}],
      platform_default_model: 'model',
      default_workspace_template: "/srv/agents/{agent_id}",
    },
  });
});

afterEach(() => {
  Object.values(apiMocks).forEach((mock) => mock.mockReset());
});

async function fillIdentity(agentId: string) {
  fireEvent.change(await screen.findByLabelText(/^Agent ID/), {
    target: { value: agentId },
  });
  fireEvent.change(screen.getByLabelText(/^Display Name/), {
    target: { value: "Workspace Agent" },
  });
}

async function selectCustomPath(user: ReturnType<typeof userEvent.setup>, path?: string) {
  await user.click(screen.getByRole("button", {name: /Change path/i}));
  if (path !== undefined) {
    fireEvent.change(screen.getByLabelText(/^Custom path/), {
      target: { value: path },
    });
  }
}

describe("agent create workspace selection", () => {
  it("rejects an empty custom workspace before calling the node", async () => {
    const user = userEvent.setup();
    renderCreatePage();
    await fillIdentity("agent-empty");
    await selectCustomPath(user, "");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(/Enter an absolute path on the target node/i)).toBeInTheDocument();
    expect(apiMocks.createNodeAgentMock).not.toHaveBeenCalled();
  });

  it("prefills the resolved default path when the user changes it", async () => {
    const user = userEvent.setup();
    renderCreatePage();
    await fillIdentity("agent-edited-path");
    expect(await screen.findByTestId("workspace-create-card")).toHaveTextContent(/runs tasks/i);
    expect(screen.getByTestId("workspace-create-card")).toHaveTextContent(/cannot change/i);

    expect(screen.queryByRole("button", { name: /Show path|Hide path/i })).toBeNull();
    expect(screen.getByText("/srv/agents/agent-edited-path")).toBeVisible();
    await selectCustomPath(user);

    expect(screen.getByLabelText(/^Custom path/)).toHaveValue(
      "/srv/agents/agent-edited-path",
    );
  });

  it("submits a custom absolute workspace for node-side validation", async () => {
    const user = userEvent.setup();
    apiMocks.createNodeAgentMock.mockResolvedValue({
      agent_id: "agent-custom",
      workspace_root: "/srv/agents/agent-custom",
      workspace_is_default: false,
    });
    renderCreatePage();
    await fillIdentity("agent-custom");
    await selectCustomPath(user, "/srv/agents/agent-custom");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-1",
        expect.objectContaining({
          workspace_root: "/srv/agents/agent-custom",
          confirm_existing_workspace: false,
        }),
      );
    });
  });

  it("forwards a custom target-Gateway path without POSIX syntax validation", async () => {
    const user = userEvent.setup();
    apiMocks.createNodeAgentMock.mockResolvedValue({
      agent_id: "agent-windows",
      workspace_root: "C:\\Gateway Data\\agent-windows",
      workspace_is_default: false,
    });
    renderCreatePage();
    await fillIdentity("agent-windows");
    await selectCustomPath(user, "C:\\Gateway Data\\agent-windows");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-1",
        expect.objectContaining({
          workspace_root: "C:\\Gateway Data\\agent-windows",
        }),
      );
    });
  });

  it("requires acknowledgement before retrying an existing workspace", async () => {
    const user = userEvent.setup();
    apiMocks.createNodeAgentMock
      .mockRejectedValueOnce(
        Object.assign(new Error("Workspace target requires confirmation."), {
          code: "workspace_confirmation_required",
          detail: "Workspace target requires confirmation.",
        }),
      )
      .mockResolvedValueOnce({
        agent_id: "agent-existing",
        workspace_root: "/srv/existing",
        workspace_is_default: false,
      });
    renderCreatePage();
    await fillIdentity("agent-existing");
    await selectCustomPath(user, "/srv/existing");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/existing directory/i);
    expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("checkbox", { name: /understand/i }));
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenLastCalledWith(
        "node-1",
        expect.objectContaining({
          workspace_root: "/srv/existing",
          confirm_existing_workspace: true,
          runtime_verification: {ticket:"verified"},
        }),
      );
    });
    expect(apiMocks.verifyRuntimeMock).toHaveBeenCalledTimes(1);
  });

  it("shows the owning Agent for a workspace assignment conflict", async () => {
    const user = userEvent.setup();
    apiMocks.createNodeAgentMock.mockRejectedValue(
      Object.assign(new Error("Workspace is already assigned."), {
        code: "workspace_already_assigned",
        detail: "Workspace is already assigned.",
        agentId: "project-analyst",
      }),
    );
    renderCreatePage();
    await fillIdentity("agent-conflict");
    await selectCustomPath(user, "/srv/assigned");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(/project-analyst.*another path/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    ["workspace_parent_missing", /parent directory does not exist on MacBook/i],
    ["workspace_parent_unusable", /parent directory is not usable on MacBook/i],
    ["workspace_target_not_directory", /target exists but is not a directory/i],
    ["workspace_initialization_failed", /could not set up this folder.*check the path and permissions/i],
  ])("preserves the draft and localizes %s", async (code, expectedMessage) => {
    const user = userEvent.setup();
    apiMocks.createNodeAgentMock.mockRejectedValue(
      Object.assign(new Error("raw server detail must not render"), { code }),
    );
    renderCreatePage();
    await fillIdentity("agent-path-error");
    await selectCustomPath(user, "/srv/projects/agent-path-error");
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(expectedMessage)).toBeInTheDocument();
    expect(screen.queryByText(/raw server detail/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Agent ID/)).toHaveValue("agent-path-error");
    expect(screen.getByLabelText(/^Display Name/)).toHaveValue("Workspace Agent");
    expect(screen.getByLabelText(/^Custom path/)).toHaveValue(
      "/srv/projects/agent-path-error",
    );
    expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(1);
  });
});


it("does not fetch or offer approval overrides when choosing a workspace", async () => {
  const user = userEvent.setup();
  renderCreatePage();
  await fillIdentity("approval-check");
  await selectCustomPath(user, "/srv/custom-cc");
  expect(screen.queryByLabelText("Approval strategy")).toBeNull();
  expect(apiMocks.getNodeApprovalRulesMock).not.toHaveBeenCalled();
});
