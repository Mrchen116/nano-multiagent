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
  pickDesktopDirectoryMock: vi.fn(),
  localNodeIdRef: { current: null as string | null },
}));

vi.mock("../../../desktop/use-desktop-local-agents", () => ({
  useDesktopLocalNodeId: () => apiMocks.localNodeIdRef.current,
}));

vi.mock("../../../desktop/desktop-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    pickDesktopDirectory: apiMocks.pickDesktopDirectoryMock,
  };
});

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
import { DesktopApiError } from "../../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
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
  setDesktopBootContextForTest(undefined);
  apiMocks.localNodeIdRef.current = null;
  Object.values(apiMocks).forEach((mock) => {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  });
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

function enableDesktopLocalPicker(options?: { capability?: boolean; localNodeId?: string | null }) {
  setDesktopBootContextForTest({
    imOrigin: "https://im.example.test",
    contextEpoch: 3,
    platform: "darwin-arm64",
    workspaceMode: "remote",
    storageKey: "https://im.example.test",
    ...(options?.capability !== undefined
      ? { capabilities: { imageViewer: true, directoryPicker: options.capability } }
      : { capabilities: { imageViewer: true, directoryPicker: true } }),
  });
  apiMocks.localNodeIdRef.current = options?.localNodeId === undefined ? "node-1" : options.localNodeId;
}

describe("agent create Desktop native folder picker", () => {
  it("opens native picker directly from default mode, shows calm notice, and submits once with confirm_existing_workspace", async () => {
    const user = userEvent.setup();
    enableDesktopLocalPicker();
    apiMocks.pickDesktopDirectoryMock.mockResolvedValueOnce({
      ok: true,
      cancelled: false,
      path: "/Users/alice/projects/repo-a",
    });
    apiMocks.createNodeAgentMock.mockResolvedValueOnce({
      agent_id: "desktop-picker-agent",
      workspace_root: "/Users/alice/projects/repo-a",
      workspace_is_default: false,
    });

    renderCreatePage();
    await fillIdentity("desktop-picker-agent");
    expect(screen.queryByRole("button", { name: /^Change path$/i })).toBeNull();

    const chooseButton = await screen.findByRole("button", { name: /^Choose folder$/i });
    expect(chooseButton.textContent).not.toMatch(/…|\.\.\./);
    await user.click(chooseButton);

    expect(apiMocks.pickDesktopDirectoryMock).toHaveBeenCalledWith({
      initial_path: "/srv/agents/desktop-picker-agent",
      title: "Choose workspace folder",
    });
    expect(await screen.findByLabelText(/^Custom path/)).toHaveValue("/Users/alice/projects/repo-a");
    const changeButton = screen.getByRole("button", { name: /^Change$/i });
    expect(changeButton).toBeVisible();
    expect(changeButton.textContent).not.toMatch(/…|\.\.\./);
    expect(screen.getByRole("button", { name: /Use default/i })).toBeVisible();
    expect(screen.getByTestId("workspace-native-picked-notice")).toHaveTextContent(/Selected folder repo-a/i);
    expect(screen.queryByText(/Enter the full folder path on the selected node/i)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /understand/i })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(1);
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-1",
        expect.objectContaining({
          workspace_root: "/Users/alice/projects/repo-a",
          confirm_existing_workspace: true,
        }),
      );
    });
  });

  it("derives template parent initial_path when agent ID is empty, and keeps default state on cancel", async () => {
    const user = userEvent.setup();
    enableDesktopLocalPicker();
    apiMocks.pickDesktopDirectoryMock.mockResolvedValueOnce({
      ok: true,
      cancelled: true,
      path: null,
    });

    renderCreatePage();
    fireEvent.change(await screen.findByLabelText(/^Display Name/), {
      target: { value: "Keep Draft" },
    });
    fireEvent.change(screen.getByLabelText(/^Agent ID/), {
      target: { value: "" },
    });

    await user.click(await screen.findByRole("button", { name: /Choose folder/i }));

    expect(apiMocks.pickDesktopDirectoryMock).toHaveBeenCalledWith({
      initial_path: "/srv/agents",
      title: "Choose workspace folder",
    });
    expect(screen.queryByLabelText(/^Custom path/)).toBeNull();
    expect(screen.getByLabelText(/^Display Name/)).toHaveValue("Keep Draft");
    expect(screen.getByRole("button", { name: /Choose folder/i })).toBeVisible();
  });

  it("supports re-picking, preserving path on cancel, preventing duplicate open, and restoring default", async () => {
    const user = userEvent.setup();
    enableDesktopLocalPicker();
    let resolvePending!: (val: { ok: true; cancelled: false; path: string }) => void;
    apiMocks.pickDesktopDirectoryMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ok: true,
        cancelled: false,
        path: "/Users/alice/projects/repo-b",
      })
      .mockResolvedValueOnce({
        ok: true,
        cancelled: true,
        path: null,
      });
    apiMocks.createNodeAgentMock.mockResolvedValueOnce({
      agent_id: "repick-agent",
      workspace_root: "/srv/agents/repick-agent",
      workspace_is_default: true,
    });

    renderCreatePage();
    await fillIdentity("repick-agent");

    const chooseBtn = await screen.findByRole("button", { name: /Choose folder/i });
    await user.click(chooseBtn);
    expect(screen.getByRole("button", { name: /Opening/i })).toBeDisabled();
    expect(apiMocks.pickDesktopDirectoryMock).toHaveBeenCalledTimes(1);

    resolvePending({ ok: true, cancelled: false, path: "/Users/alice/projects/repo-a" });
    expect(await screen.findByLabelText(/^Custom path/)).toHaveValue("/Users/alice/projects/repo-a");

    await user.click(screen.getByRole("button", { name: /^Change$/i }));
    expect(apiMocks.pickDesktopDirectoryMock).toHaveBeenLastCalledWith({
      initial_path: "/Users/alice/projects/repo-a",
      title: "Choose workspace folder",
    });
    expect(await screen.findByLabelText(/^Custom path/)).toHaveValue("/Users/alice/projects/repo-b");

    await user.click(screen.getByRole("button", { name: /^Change$/i }));
    expect(screen.getByLabelText(/^Custom path/)).toHaveValue("/Users/alice/projects/repo-b");
    expect(screen.getByTestId("workspace-native-picked-notice")).toHaveTextContent(/Selected folder repo-b/i);

    await user.click(screen.getByRole("button", { name: /Use default/i }));
    expect(screen.queryByLabelText(/^Custom path/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));
    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-1",
        expect.objectContaining({
          workspace_root: null,
          confirm_existing_workspace: false,
        }),
      );
    });
  });

  it("clears native confirmation when user edits the path manually and requires checkbox for existing folder", async () => {
    const user = userEvent.setup();
    enableDesktopLocalPicker();
    apiMocks.pickDesktopDirectoryMock.mockResolvedValueOnce({
      ok: true,
      cancelled: false,
      path: "/Users/alice/projects/repo-a",
    });
    apiMocks.createNodeAgentMock
      .mockRejectedValueOnce(
        Object.assign(new Error("Workspace target requires confirmation."), {
          code: "workspace_confirmation_required",
          detail: "Workspace target requires confirmation.",
        }),
      )
      .mockResolvedValueOnce({
        agent_id: "edited-after-pick",
        workspace_root: "/Users/alice/projects/repo-b",
        workspace_is_default: false,
      });

    renderCreatePage();
    await fillIdentity("edited-after-pick");
    await user.click(await screen.findByRole("button", { name: /Choose folder/i }));
    const input = await screen.findByLabelText(/^Custom path/);
    expect(screen.getByTestId("workspace-native-picked-notice")).toHaveTextContent(/Selected folder repo-a/i);

    fireEvent.change(input, { target: { value: "/Users/alice/projects/repo-b" } });
    expect(screen.queryByTestId("workspace-native-picked-notice")).toBeNull();
    expect(screen.getByText(/Enter the full folder path on the selected node/i)).toBeVisible();

    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/existing directory/i);
    expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
      "node-1",
      expect.objectContaining({
        workspace_root: "/Users/alice/projects/repo-b",
        confirm_existing_workspace: false,
      }),
    );

    await user.click(screen.getByRole("checkbox", { name: /understand/i }));
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));
    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenLastCalledWith(
        "node-1",
        expect.objectContaining({
          workspace_root: "/Users/alice/projects/repo-b",
          confirm_existing_workspace: true,
        }),
      );
    });
  });

  it("resets workspace to default when switching from local node to remote node even after manual edit", async () => {
    const user = userEvent.setup();
    enableDesktopLocalPicker({ localNodeId: "node-1" });
    apiMocks.listNodesMock.mockResolvedValue([
      agentNode({ node_id: "node-1", alias: "My Mac", last_heartbeat_at: "2026-08-07T00:00:00Z" }),
      agentNode({ node_id: "node-2", alias: "Cloud Linux", last_heartbeat_at: "2026-08-07T00:00:00Z" }),
    ]);
    apiMocks.getNodeCreateStateMock.mockImplementation(async (id: string) => ({
      node: agentNode({ node_id: id, alias: id === "node-1" ? "My Mac" : "Cloud Linux", last_heartbeat_at: "2026-08-07T00:00:00Z" }),
      capabilities: {
        node_id: id,
        node_name: id === "node-1" ? "My Mac" : "Cloud Linux",
        node_status: "online",
        skills: [],
        tools: [],
        model_options: [{ name: "model", provider: "demo" }],
        platform_default_model: "model",
        default_workspace_template: id === "node-1" ? "/Users/alice/ws/{agent_id}" : "/srv/linux/{agent_id}",
      },
    }));
    apiMocks.pickDesktopDirectoryMock.mockResolvedValueOnce({
      ok: true,
      cancelled: false,
      path: "/Users/alice/projects/local-only",
    });

    renderCreatePage();
    await fillIdentity("switch-node-agent");
    await user.click(await screen.findByRole("button", { name: /Choose folder/i }));
    const input = await screen.findByLabelText(/^Custom path/);
    fireEvent.change(input, { target: { value: "/Users/alice/projects/local-edited" } });

    await user.selectOptions(screen.getByLabelText(/Owning Node|所属节点/i), "node-2");

    await waitFor(() => {
      expect(screen.queryByLabelText(/^Custom path/)).toBeNull();
      expect(screen.getByRole("button", { name: /^Change path$/i })).toBeVisible();
      expect(screen.queryByRole("button", { name: /Choose folder/i })).toBeNull();
      expect(screen.getByText("/srv/linux/switch-node-agent")).toBeVisible();
    });
  });

  it("keeps string input on remote Desktop nodes and legacy Desktop shells without directoryPicker capability", async () => {
    enableDesktopLocalPicker({ capability: false, localNodeId: "node-1" });
    renderCreatePage();
    await fillIdentity("legacy-shell");
    expect(await screen.findByRole("button", { name: /^Change path$/i })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Choose folder/i })).toBeNull();
  });

  it("handles 404/405 silent fallback, 409 busy/session_changed ignore, and 503 fallback notice cleanly", async () => {
    const user = userEvent.setup();
    enableDesktopLocalPicker();
    apiMocks.pickDesktopDirectoryMock
      .mockRejectedValueOnce(new DesktopApiError(409, "Busy", "directory_picker_busy"))
      .mockRejectedValueOnce(new DesktopApiError(409, "Session changed", "desktop_session_changed"))
      .mockRejectedValueOnce(new DesktopApiError(503, "Unavailable", "directory_picker_unavailable"));

    renderCreatePage();
    await fillIdentity("error-routing");

    // 409 busy -> stays in default mode, no fallback
    await user.click(await screen.findByRole("button", { name: /Choose folder/i }));
    expect(screen.queryByLabelText(/^Custom path/)).toBeNull();

    // 409 desktop_session_changed -> stays in default mode, no fallback
    await user.click(screen.getByRole("button", { name: /Choose folder/i }));
    expect(screen.queryByLabelText(/^Custom path/)).toBeNull();

    // 503 unavailable -> degrades to editable custom path with fallback notice
    await user.click(screen.getByRole("button", { name: /Choose folder/i }));
    expect(await screen.findByLabelText(/^Custom path/)).toHaveValue("/srv/agents/error-routing");
    expect(screen.getByText(/Couldn’t open the system folder picker/i)).toBeVisible();

    // 404 on re-pick -> silently disables picker button for this session
    apiMocks.pickDesktopDirectoryMock.mockRejectedValueOnce(new DesktopApiError(404, "Not Found"));
    await user.click(screen.getByRole("button", { name: /^Change$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^Change$/i })).toBeNull();
    });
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
