import { testAuthUser } from "../../../test/auth-user";
import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  getNodeCreateStateMock: vi.fn(),
  getNodeApprovalRulesMock: vi.fn(),
  createNodeAgentMock: vi.fn(),
  createConversationMock: vi.fn(),
  listNodesMock: vi.fn(),
  listAgentSummariesMock: vi.fn(),
  promptPreviewMock: vi.fn(),
  nodePromptPreviewMock: vi.fn()
}));

vi.mock("../../chat/chat-api", () => ({ createConversation: apiMocks.createConversationMock }));

vi.mock("./im-agent-config-api", () => ({
  getNodeCreateState: apiMocks.getNodeCreateStateMock,
  getNodeApprovalRules: apiMocks.getNodeApprovalRulesMock,
  createNodeAgent: apiMocks.createNodeAgentMock,
  verifyRuntime: async () => ({status:"verified",ticket:"verified"}),
  listNodes: apiMocks.listNodesMock,
  listAgentSummaries: apiMocks.listAgentSummariesMock,
  promptPreview: apiMocks.promptPreviewMock,
  nodePromptPreview: apiMocks.nodePromptPreviewMock,
  isConfigApplyPendingError: (error: unknown) => error instanceof Error && error.message.includes("config_apply_pending"),
  getAgentConfigRequestStatus: (error: unknown) => {
    const match = error instanceof Error ? error.message.match(/failed:\s*(\d{3})\b/) : null;
    return match ? Number(match[1]) : null;
  },
  getAgentConfigRequestDetail: (error: unknown) =>
    error instanceof Error && "detail" in error ? error.detail : error instanceof Error ? error.message.split(" failed: ").at(-1) ?? error.message : "request failed",
}));

vi.mock("../../personal-agent/personal-agent-api", () => ({ getPersonalAgent: async () => ({binding:null,creation:null}) }));

vi.mock("../../chat/contacts-api", async importOriginal => ({
  ...await importOriginal<typeof import("../../chat/contacts-api")>(),
  listContacts: apiMocks.listAgentSummariesMock,
}));

import { useAuthStore } from "../../auth/auth-store";
import { AgentCreatePage } from "./agent-create-page";
import { agentNode, nodeCapabilities, savedAgentConfig } from "../../../test/agent-settings-fixtures";

function renderCreatePage() {
  const queryClient = createTestQueryClient();

  const router = createMemoryRouter(
    [
      {
        path: "/settings/nodes/:nodeId/agents/new",
        element: (
          <>
            <Link to="/chat">Chat</Link>
            <AgentCreatePage />
          </>
        )
      },
      { path: "/settings/agents", element: <p>Agent list</p> },
      { path: "/settings/agents/:agentId", element: <p>Agent detail</p> },
      { path: "/chat", element: <p>Chat</p> },
      { path: "/chat/:id", element: <p>Direct chat</p> }
    ],
    { initialEntries: ["/settings/nodes/node-1/agents/new"] }
  );

  return {
    queryClient,
    router,
    ...render(withDataRouter(queryClient, router))
  };
}

afterEach(() => {
  useAuthStore.setState({user: null});
  apiMocks.getNodeCreateStateMock.mockReset();
  apiMocks.getNodeApprovalRulesMock.mockReset();
  apiMocks.createNodeAgentMock.mockReset();
  apiMocks.createConversationMock.mockReset();
  apiMocks.listNodesMock.mockReset();
  apiMocks.listAgentSummariesMock.mockReset();
  apiMocks.promptPreviewMock.mockReset();
  apiMocks.nodePromptPreviewMock.mockReset();
});

beforeEach(() => {
  apiMocks.getNodeApprovalRulesMock.mockResolvedValue({inherited_approval_rules: "codex"});
  apiMocks.listAgentSummariesMock.mockResolvedValue([]);
});

function mockNodes() {
  apiMocks.listNodesMock.mockResolvedValue([
    agentNode({ alias: "MacBook" })
  ]);
}

function creationCapabilities(fields: Parameters<typeof nodeCapabilities>[0] = {}) {
  return nodeCapabilities({
    model_options: [{ name: "codex_oauth:gpt-5.5", provider: "openai_compat" }],
    platform_default_model: "codex_oauth:gpt-5.5",
    ...fields,
  });
}

function mockCreateState() {
  apiMocks.getNodeCreateStateMock.mockResolvedValue({
    node: agentNode(),
    capabilities: creationCapabilities()
  });
}

function mockAgentSummaries() {
  useAuthStore.setState({ user: testAuthUser("owner-1", "owner", "Owner") });
  apiMocks.listAgentSummariesMock.mockResolvedValue([
    {
      agent_id: "existing-agent",
      owner_id: "owner-1",
      display_name: "Existing Agent",
      description: "",
      profile_version: 1,
      default_model: null,
      workspace_root: "",
      workspace_is_default: false,
      node_status: "online"
    }
  ]);
}

describe("agent create page", () => {
  it("previews the draft, offers an editable ID and keeps capabilities optional", async () => {
    const user = userEvent.setup();
    mockNodes();
    apiMocks.getNodeCreateStateMock.mockResolvedValue({node: agentNode(), capabilities: creationCapabilities()});
    renderCreatePage();
    await user.type(await screen.findByLabelText(/^Display Name/), "Meadow");
    const model = screen.getByLabelText<HTMLSelectElement>("Default Model");
    expect(Array.from(model.options, option => option.value)).toEqual(["codex_oauth:gpt-5.5", "__add_model__"]);
    expect(screen.getByLabelText(/^Initial role agreement/)).toHaveAccessibleDescription(/leave this blank.*discuss.*assistant/i);
    expect(screen.getByText("Meadow").closest(".agent-cover")).toBeTruthy();
    await user.click(screen.getByRole("button", {name:"Note"}));
    await user.click(screen.getByRole("button", {name:"Sky"}));
    const choice = screen.getByRole("button", {name:"Note"}).querySelector("svg")!;
    expect(document.querySelector(".agent-cover-face svg")).toHaveAttribute("data-avatar", choice.dataset.avatar);
    expect(screen.queryByRole("button", {name: "Generate ID"})).toBeNull();
    const id = screen.getByLabelText(/^Agent ID/);
    const name = screen.getByLabelText(/^Display Name/);
    expect(id).toHaveValue("meadow");
    await user.click(id);
    fireEvent.change(name, {target: {value: "Code Reviewer"}});
    expect(id).toHaveValue("code-reviewer");
    fireEvent.change(name, {target: {value: "小麦"}});
    await waitFor(() => expect(id).toHaveValue("xiaomai"));
    fireEvent.change(name, {target: {value: "小麦".repeat(48)}});
    await waitFor(() => expect(id).toHaveValue("xiaomai".repeat(48).slice(0, 64)));
    await user.clear(id);
    await user.type(id, "my_id");
    fireEvent.change(name, {target: {value: "Renamed"}});
    expect(id).toHaveValue("my_id");
    await user.clear(id);
    fireEvent.change(name, {target: {value: "Another name"}});
    expect(id).toHaveValue("");
    const options = (await screen.findByTestId("pill-selector-tools-toggle")).closest("details");
    expect(options?.open).toBe(false);
    await user.click(options!.querySelector("summary")!);
    expect(options?.open).toBe(true);
  });

  it("keeps manual edits safe from late pinyin and offers no random fallback", async () => {
    mockNodes();
    mockCreateState();
    renderCreatePage();
    const name = await screen.findByLabelText(/^Display Name/);
    const id = screen.getByLabelText(/^Agent ID/);
    fireEvent.change(name, {target: {value: "Before"}});
    fireEvent.change(name, {target: {value: "小麦"}});
    expect(id).toHaveValue("");
    fireEvent.submit(screen.getByTestId("agent-create"));
    expect(apiMocks.createNodeAgentMock).not.toHaveBeenCalled();
    fireEvent.change(name, {target: {value: "After"}});
    await act(async () => { await import("tiny-pinyin"); });
    expect(id).toHaveValue("after");
    fireEvent.change(name, {target: {value: "🌸"}});
    expect(id).toHaveValue("");
    fireEvent.change(name, {target: {value: "小麦"}});
    fireEvent.change(id, {target: {value: "manual"}});
    await act(async () => { await import("tiny-pinyin"); });
    expect(id).toHaveValue("manual");
  });

  it("uses cached directory IDs even without the desktop rail cache", async () => {
    mockNodes();
    mockCreateState();
    const {queryClient} = renderCreatePage();
    const name = await screen.findByLabelText(/^Display Name/);
    const self = useAuthStore.getState().user?.id;
    queryClient.setQueryData(["contacts", self], [{agent_id:"notes"}]);
    queryClient.setQueryData(["public-agents", self], [{agent_id:"notes-2"}]);
    fireEvent.change(name, {target: {value: "Notes"}});
    expect(screen.getByLabelText(/^Agent ID/)).toHaveValue("notes-3");
  });

  it("skips known IDs and leaves a server collision for the user to confirm", async () => {
    mockNodes();
    mockCreateState();
    mockAgentSummaries();
    apiMocks.createNodeAgentMock.mockRejectedValue(Object.assign(new Error("POST failed: 409"), {detail:"agent_id already exists"}));
    renderCreatePage();
    await screen.findByText("Existing Agent");
    const name = screen.getByLabelText(/^Display Name/);
    const id = screen.getByLabelText(/^Agent ID/);
    fireEvent.change(name, {target: {value: "Existing Agent"}});
    expect(id).toHaveValue("existing-agent-2");
    const submit = screen.getByRole("button", {name:/^Create agent$/i});
    await userEvent.click(submit);
    await waitFor(() => expect(id).toHaveValue("existing-agent-3"));
    expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(1);
    fireEvent.change(id, {target: {value: "mine"}});
    await userEvent.click(submit);
    await waitFor(() => expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(2));
    expect(id).toHaveValue("mine");
  });

  it("retries node options as well as capabilities after a reconnect", async () => {
    mockNodes();
    mockCreateState();
    apiMocks.listNodesMock.mockResolvedValueOnce([]);
    apiMocks.getNodeCreateStateMock.mockRejectedValueOnce(new Error("node disconnected"));
    renderCreatePage();
    await userEvent.click(await screen.findByRole("button", { name: /Retry/i }));
    expect(await screen.findByRole("heading", { name: /New agent/i })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /MacBook.*online/i })).toBeInTheDocument();
  });

  it("creates a global agent without offering a mode switch and opens chat", async () => {
    const user = userEvent.setup();
    mockNodes();
    const nodes = await apiMocks.listNodesMock();
    apiMocks.listNodesMock.mockResolvedValue([...nodes, {...nodes[0], node_id: "node-2", node_name: "Mini"}]);

    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: nodeCapabilities({
        skills: [
          { name: "plan", description: "Plan work" },
          { name: "review", description: "Review work" }
        ],
        tools: [
          { name: "read", description: "Read files" },
          { name: "bash", description: "Run shell commands" }
        ],
        model_options: [
          {
            name: "codex_oauth:gpt-5.5",
            provider: "openai_compat",
            reasoning: { kind: "selectable", default: "high", levels: ["high", "max"] },
          },
          {
            name: "kimiCoding:K2.6",
            provider: "anthropic",
            reasoning: { kind: "selectable", default: "high", levels: ["high", "max"] },
          },
        ],
        platform_default_model: "codex_oauth:gpt-5.5",
      })
    });
    apiMocks.createConversationMock.mockResolvedValue({ id: "new-direct-chat" });
    apiMocks.createNodeAgentMock.mockResolvedValue({
      agent_id: "agent-new",
      owner_id: "",
      display_name: "Agent New",
      description: "runtime-created helper",
      skills: ["plan"],
      tool_allowlist: ["read"],
      collaboration_scope: "team",
      default_model: null,
      reasoning_effort: "max",
      workspace_root: "/tmp/agent-new-workspace",
      workspace_is_default: false,
      profile_version: 1,
      node_id: "node-1",
      node_name: "MacBook",
      node_status: "online",
      bound_nodes: ["node-1"],
      updated_at: "2026-03-13T10:00:00Z"
    });
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      {
        agent_id: "agent-new",
        owner_id: "",
        display_name: "Agent New",
        description: "runtime-created helper",
        profile_version: 1,
        default_model: null,
        workspace_root: "/tmp/agent-new-workspace",
        workspace_is_default: false,
        node_status: "online"
      }
    ]);

    const { queryClient, router } = renderCreatePage();

    expect(await screen.findByRole("heading", { name: /New agent/i })).toBeInTheDocument();

    expect(screen.getByLabelText(/Owning Node/i)).toBeInTheDocument();
    expect(await screen.findByLabelText(/^Initial role agreement/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Custom Instructions/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("radio",{name:/Single thread/i})).toBeNull();
    await user.selectOptions(screen.getByLabelText(/Owning Node/i), "node-2");
    await user.selectOptions(screen.getByLabelText(/Owning Node/i), "node-1");
    expect(document.querySelector('[name="work_mode"]')).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Agent ID/), { target: { value: "agent-new" } });
    fireEvent.change(screen.getByLabelText(/^Display Name/), { target: { value: "Agent New" } });
    fireEvent.click(screen.getByRole("button", {name:"Note"}));
    fireEvent.click(screen.getByRole("button", {name:"Sky"}));
    fireEvent.change(screen.getByLabelText("Signature"), { target: { value: "runtime-created helper" } });
    fireEvent.change(await screen.findByLabelText(/^Initial role agreement/), { target: { value: "You are Agent New." } });
    await user.click(await screen.findByRole("button", {name:"Manage skills"}));
    await user.click(screen.getByRole("button", { name: /plan/i }));
    await user.click(screen.getByTestId("pill-selector-tools-toggle"));
    await user.click(screen.getByRole("button", { name: /^read$/i }));
    await user.selectOptions(screen.getByLabelText("Reasoning effort"), "max");
    expect(screen.queryByLabelText("Approval strategy")).toBeNull();
    const scope = screen.getByLabelText("Collaboration scope");
    expect(scope).toHaveValue("team");
    await user.selectOptions(scope, "owner_only");
    expect(screen.getByText(/Hidden from teammates; collaborates only with you and your own assistants/i)).toBeInTheDocument();

    expect(screen.getByRole("radio", {name:/Native/})).toBeChecked();
    expect(screen.queryByRole("button", { name: "delegate_worker" })).toBeNull();
    await user.click(screen.getByRole("radio", {name:/Super/}));
    const help = screen.getByRole("button", {name:"About execution modes"});
    await user.click(help);
    expect(screen.getAllByRole("figure")).toHaveLength(2);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(help).toHaveFocus());
    expect(screen.getByRole("radio", {name:/Super/})).toBeChecked();
    {
      for (const tool of ["inbox", "conversations", "read_messages", "search_messages", "threads", "send_message", "download_attachment", "delegate_worker", "read_worker"]) expect(screen.getByRole("button", { name: tool })).toHaveAttribute("aria-pressed", "true");
      await user.click(screen.getByRole("button", { name: "delegate_worker" }));
      expect(screen.getByRole("button", { name: "delegate_worker" })).toHaveAttribute("aria-pressed", "true");
      await user.click(screen.getByRole("button", { name: "read_worker" }));
      expect(screen.getByRole("button", { name: "read_worker" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("status")).toBeInTheDocument();
    }
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith("node-1", {
        avatar_variant:14,
        runtime_verification:{ticket:"verified"},
        agent_id: "agent-new",
        owner_id: "",
        display_name: "Agent New",
        description: "runtime-created helper",
        signature_mode: "manual",
        initial_role: "You are Agent New.",
        features: {},
        skills: ["plan"],
        skills_selection_mode: "explicit_denylist",
        tool_allowlist: ["read"],
        collaboration_scope: "owner_only",
        main_runtime: "dsh",
        default_model: "codex_oauth:gpt-5.5",
        model_fallbacks: [],
        reasoning_effort: "max",
        work_mode: "global",
        execution_mode: "super",
        worker_policy: null,
        workspace_root: null,
        confirm_existing_workspace: false
      });
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat/new-direct-chat");
      expect(apiMocks.createConversationMock).toHaveBeenCalledWith({type:"direct",title:"Agent New",participants:[{type:"agent",id:"agent-new"}]});
    });

    expect(queryClient.getQueryData(["settings", "agents"])).toEqual([
      expect.objectContaining({
        agent_id: "agent-new",
        display_name: "Agent New"
      })
    ]);
  }, 10_000);

  it("blocks submission and explains required fields", async () => {
    const user = userEvent.setup();
    mockNodes();

    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: creationCapabilities()
    });

    const { router } = renderCreatePage();

    await screen.findByLabelText(/^Initial role agreement/);
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(/Agent ID is required/i)).toBeInTheDocument();
    expect(screen.getByText(/Display name is required/i)).toBeInTheDocument();
    expect(apiMocks.createNodeAgentMock).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/settings/nodes/node-1/agents/new");
  });

  it("rejects an initial role exceeding 2,000 UTF-16 units", async () => {
    const user = userEvent.setup();
    mockNodes();

    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: creationCapabilities()
    });

    const { router } = renderCreatePage();

    await screen.findByRole("heading", { name: /New agent/i });
    fireEvent.change(screen.getByLabelText(/^Agent ID/), {target: {value: "role-agent"}});
    fireEvent.change(screen.getByLabelText(/^Display Name/), {target: {value: "Role agent"}});
    fireEvent.change(await screen.findByLabelText(/^Initial role agreement/), {target: {value: "😀".repeat(1000) + "x"}});
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(screen.getByLabelText(/^Initial role agreement/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getAllByText(/initial role exceeds/i).length).toBeGreaterThan(0);
    expect(apiMocks.createNodeAgentMock).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/settings/nodes/node-1/agents/new");
  });

  it("enables discoverable skills with an empty denylist in the create payload", async () => {
    const user = userEvent.setup();
    mockNodes();
    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: creationCapabilities({
        skills: [
          {
            name: "pa-global",
            description: "PA global",
            default_on: true,
            location: "/Users/test/.nanoassistant/skills/pa-global/SKILL.md"
          },
          {
            name: "compat-claude",
            description: "Compat",
            default_on: false,
            location: "/Users/test/.claude/skills/compat-claude/SKILL.md"
          }
        ],
      })
    });
    apiMocks.createNodeAgentMock.mockResolvedValue(savedAgentConfig({
      agent_id: "agent-default-skills",
      owner_id: "",
      display_name: "Agent Default Skills",
      workspace_root: "/tmp/agent-default-skills",
      bound_nodes: ["node-1"],
    }));

    renderCreatePage();

    await screen.findByRole("heading", { name: /New agent/i });
    await user.click(await screen.findByRole("button", {name:"Manage skills"}));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "pa-global" })).toHaveAttribute("aria-pressed", "true");
    });
    expect(screen.getByRole("option", {name:/^(Global|全局)$/})).toBeInTheDocument();
    expect(screen.getByRole("option", {name:/Compatibility|兼容来源/})).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Agent ID/), { target: { value: "agent-default-skills" } });
    fireEvent.change(screen.getByLabelText(/^Display Name/), { target: { value: "Agent Default Skills" } });
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-1",
        expect.objectContaining({
          agent_id: "agent-default-skills",
          skills: []
        })
      );
    });
  });

  it("resets auto default skills when switching nodes", async () => {
    const user = userEvent.setup();
    apiMocks.listNodesMock.mockResolvedValue([
      agentNode({ alias: "MacBook" }),
      agentNode({ node_id: "node-2", node_name: "Linux Box", alias: "Linux Box" })
    ]);
    apiMocks.getNodeCreateStateMock.mockImplementation(async (nodeId: string) => ({
      node: agentNode({ node_id: nodeId, node_name: nodeId === "node-1" ? "MacBook" : "Linux Box" }),
      capabilities: creationCapabilities({
        node_id: nodeId,
        node_name: nodeId === "node-1" ? "MacBook" : "Linux Box",
        skills:
          nodeId === "node-1"
            ? [
                { name: "node-one-global", description: "", default_on: true, location: "/Users/test/.nanoassistant/skills/node-one-global/SKILL.md" },
                { name: "node-one-compat", description: "", location: "/Users/test/.claude/skills/node-one-compat/SKILL.md" }
              ]
            : [
                { name: "node-two-global", description: "", default_on: true, location: "/Users/test/.nanoassistant/skills/node-two-global/SKILL.md" }
              ],
      })
    }));
    apiMocks.createNodeAgentMock.mockResolvedValue(savedAgentConfig({
      agent_id: "agent-node-two",
      owner_id: "",
      display_name: "Agent Node Two",
      workspace_root: "/tmp/agent-node-two",
      node_id: "node-2",
      node_name: "Linux Box",
      bound_nodes: ["node-2"],
    }));

    renderCreatePage();

    await user.click(await screen.findByRole("button", {name:"Manage skills"}));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "node-one-global" })).toHaveAttribute("aria-pressed", "true");
    });
    await user.click(screen.getByRole("button", { name: "node-one-compat" }));
    expect(screen.getByRole("button", { name: "node-one-compat" })).toHaveAttribute("aria-pressed", "false");

    await user.selectOptions(screen.getByLabelText(/^Owning Node/), "node-2");

    await user.click(await screen.findByRole("button", {name:"Manage skills"}));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "node-two-global" })).toHaveAttribute("aria-pressed", "true");
    });
    expect(screen.queryByRole("button", { name: "node-one-compat" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Agent ID/), { target: { value: "agent-node-two" } });
    fireEvent.change(screen.getByLabelText(/^Display Name/), { target: { value: "Agent Node Two" } });
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    await waitFor(() => {
      expect(apiMocks.createNodeAgentMock).toHaveBeenCalledWith(
        "node-2",
        expect.objectContaining({
          agent_id: "agent-node-two",
          skills: []
        })
      );
    });
  });

  it("surfaces API errors without leaving the form", async () => {
    const user = userEvent.setup();
    mockNodes();

    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: creationCapabilities()
    });
    apiMocks.createNodeAgentMock.mockRejectedValue(
      new Error("POST /im/v1/nodes/node-1/agents failed: 409 (agent already exists)")
    );

    const { router } = renderCreatePage();

    fireEvent.change(await screen.findByLabelText(/^Agent ID/), { target: { value: "agent-new" } });
    fireEvent.change(screen.getByLabelText(/^Display Name/), { target: { value: "Agent New" } });
    fireEvent.click(screen.getByRole("button", {name:"Note"}));
    fireEvent.click(screen.getByRole("button", {name:"Sky"}));
    fireEvent.change(await screen.findByLabelText(/^Initial role agreement/), { target: { value: "You are Agent New." } });
    await user.click(screen.getByRole("button", { name: /^Create agent$/i }));

    expect(await screen.findByText(/409.*agent already exists/i)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/nodes/node-1/agents/new");
  });

  it("retries a pending create and opens the recovered agent", async () => {
    const user = userEvent.setup();
    mockNodes();
    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        skills: [],
        tools: [],
        model_options: [{
          name: "adjustable",
          provider: "provider-a",
          reasoning: { kind: "selectable", default: "medium", levels: ["medium", "high"] },
        }],
        platform_default_model: null,
      },
    });
    apiMocks.createNodeAgentMock
      .mockRejectedValueOnce(
        new Error("POST /im/v1/nodes/node-1/agents failed: 503 (config_apply_pending)"),
      )
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        agent_id: "pending-agent",
        owner_id: "owner-1",
        display_name: "Pending Agent",
        description: "",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "team",
        default_model: "adjustable",
        reasoning_effort: "high",
        workspace_root: "/tmp/pending-agent",
        workspace_is_default: true,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        bound_nodes: ["node-1"],
        updated_at: "2026-03-13T10:00:00Z",
      });

    const { router } = renderCreatePage();
    fireEvent.change(await screen.findByLabelText(/^Agent ID/), { target: { value: "pending-agent" } });
    fireEvent.change(screen.getByLabelText(/^Display Name/), { target: { value: "Pending Agent" } });
    await user.selectOptions(screen.getByLabelText("Default Model"), "adjustable");
    await user.selectOptions(screen.getByLabelText("Reasoning effort"), "high");
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: /^Create agent$/i }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole("status")).toHaveTextContent(/Confirming save/i);
    expect(screen.getByLabelText(/^Agent ID/)).toHaveValue("pending-agent");
    expect(screen.getByLabelText(/^Agent ID/)).toBeDisabled();
    expect(screen.getByLabelText(/Owning Node/i)).toBeDisabled();
    expect(screen.getByLabelText("Reasoning effort")).toHaveValue("high");
    for (const button of screen.getAllByRole("button", { name: /Create agent/i })) {
      expect(button).toBeDisabled();
    }

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(2);
    expect(apiMocks.createNodeAgentMock.mock.calls[1]).toEqual(apiMocks.createNodeAgentMock.mock.calls[0]);
    expect(screen.getByLabelText(/^Agent ID/)).toBeDisabled();
    expect(screen.getByLabelText(/Owning Node/i)).toBeDisabled();
    fireEvent.click(screen.getByRole("button", {name: "Retry confirmation"}));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(apiMocks.createNodeAgentMock.mock.calls[2]).toEqual(apiMocks.createNodeAgentMock.mock.calls[0]);
    expect(router.state.location.pathname).toBe("/settings/agents/pending-agent");
    vi.useRealTimers();
  });

  it("shows the desktop agent rail and switches immediately from an untouched form", async () => {
    const user = userEvent.setup();
    mockNodes();
    mockCreateState();
    mockAgentSummaries();

    const { router } = renderCreatePage();

    expect(await screen.findByTestId("agents-rail-desktop")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Existing Agent/i }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/agents/existing-agent");
    });
    expect(screen.queryByRole("dialog", { name: /Unsaved changes/i })).not.toBeInTheDocument();
  });

  it("keeps an edited form until the user confirms leaving", async () => {
    const user = userEvent.setup();
    mockNodes();
    mockCreateState();
    mockAgentSummaries();

    const { router } = renderCreatePage();

    const agentId = await screen.findByLabelText(/^Agent ID/);
    await user.type(agentId, "draft-agent");
    await user.click(screen.getByRole("button", { name: /Existing Agent/i }));

    expect(await screen.findByRole("dialog", { name: /Unsaved changes/i })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/nodes/node-1/agents/new");
    expect(agentId).toHaveValue("draft-agent");

    await user.click(screen.getByRole("button", { name: /Keep editing/i }));
    expect(screen.queryByRole("dialog", { name: /Unsaved changes/i })).not.toBeInTheDocument();
    expect(agentId).toHaveValue("draft-agent");

    await user.click(screen.getByRole("button", { name: /Existing Agent/i }));
    await user.click(screen.getByRole("button", { name: /Leave without saving/i }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/settings/agents/existing-agent");
    });
  });

  it("asks before global in-app navigation leaves an edited form", async () => {
    const user = userEvent.setup();
    mockNodes();
    mockCreateState();

    const { router } = renderCreatePage();

    await user.type(await screen.findByLabelText(/^Agent ID/), "draft-agent");
    await user.click(screen.getByRole("link", { name: "Chat" }));

    expect(await screen.findByRole("dialog", { name: /Unsaved changes/i })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/nodes/node-1/agents/new");

    await user.click(screen.getByRole("button", { name: /Leave without saving/i }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat");
    });
  });

  it("asks before Cancel leaves an edited form", async () => {
    const user = userEvent.setup();
    mockNodes();
    mockCreateState();

    const { router } = renderCreatePage();

    await user.type(await screen.findByLabelText(/^Agent ID/), "draft-agent");
    await user.click(screen.getAllByRole("link", { name: /^Cancel$/i })[0]);

    expect(await screen.findByRole("dialog", { name: /Unsaved changes/i })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/nodes/node-1/agents/new");
  });
});

describe("agent create prompt preview", () => {
  function mockCreateState() {
    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: creationCapabilities({
        skills: [
          { name: "plan", description: "Plan work" },
          { name: "review", description: "Review work" }
        ],
        tools: [
          { name: "read", description: "Read files" }
        ],
      })
    });
  }

  it("explains an existing ROLE conflict while preserving the creation draft", async () => {
    mockNodes();
    mockCreateState();
    apiMocks.createNodeAgentMock.mockRejectedValue(Object.assign(new Error("create failed: 409"), {code: "role_conflict"}));
    renderCreatePage();
    await screen.findByRole("heading", {name: /New agent/i});
    fireEvent.change(screen.getByLabelText(/^Agent ID/), {target: {value: "role-conflict"}});
    fireEvent.change(screen.getByLabelText(/^Display Name/), {target: {value: "Role conflict"}});
    fireEvent.change(await screen.findByLabelText(/^Initial role agreement/), {target: {value: "New proposed responsibilities"}});
    fireEvent.click(screen.getByRole("button", {name: /^Create agent$/i}));
    expect(await screen.findByText(/This workspace already has a different role agreement/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Initial role agreement/)).toHaveValue("New proposed responsibilities");
    expect(screen.queryByText(/configuration has changed/i)).not.toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText(/^Initial role agreement/), {target: {value: ""}});
    fireEvent.click(screen.getByRole("button", {name: /^Create agent$/i}));
    await waitFor(() => expect(apiMocks.createNodeAgentMock).toHaveBeenCalledTimes(2));
    expect(apiMocks.createNodeAgentMock.mock.calls[1][1].initial_role).toBeUndefined();
  });

  it("previews selected skills without sending the initial role", async () => {
    const user = userEvent.setup();
    mockNodes();
    mockCreateState();
    apiMocks.nodePromptPreviewMock.mockResolvedValue("## Preview");

    renderCreatePage();
    await screen.findByText(/Select a node/i);

    const previewToggle = await screen.findByRole("button", { name: /Preview stable system prompt/i });
    fireEvent.change(await screen.findByLabelText(/^Initial role agreement/), {target: {value: "Unsaved initial role"}});
    await user.click(previewToggle);

    await waitFor(() => {
      expect(apiMocks.nodePromptPreviewMock).toHaveBeenCalled();
    });

    const calls = apiMocks.nodePromptPreviewMock.mock.calls;
    const lastCall = calls[calls.length - 1];
    const body = lastCall[1] as {
      skill_ids?: string[];
      agent_id_hint?: string;
      work_mode?: string;
      workspace_mode?: string;
      workspace_root?: string | null;
    };
    expect(body).not.toHaveProperty("initial_role");
    expect(body).not.toHaveProperty("custom_prompt");
    expect(body).toHaveProperty("skill_ids");
    expect(body).toHaveProperty("execution_mode", "native");
    expect(body.work_mode).toBe("global");
    expect(body.workspace_mode).toBe("default");
    expect(body.workspace_root).toBeNull();
  });

  it("keeps fallbacks collapsed beside the default model label", async () => {
    const user = userEvent.setup();
    mockNodes();
    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: nodeCapabilities({
        model_options: [
          { name: "codex_oauth:gpt-5.5", provider: "openai_compat" },
          { name: "glm-4.6", provider: "zhipu" }
        ],
        platform_default_model: "codex_oauth:gpt-5.5",
      })
    });

    renderCreatePage();
    const toggle = await screen.findByRole("button", { name: /Fallbacks unset/i });
    const primary = screen.getByLabelText<HTMLSelectElement>("Default Model");
    expect(Array.from(primary.options, option => option.value)).toEqual(["codex_oauth:gpt-5.5", "glm-4.6", "__add_model__"]);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /\+ Add fallback/i })).toBeNull();
    await user.click(toggle);
    await user.click(await screen.findByRole("button", { name: /\+ Add fallback/i }));
    expect(screen.getByLabelText("Fallback 1")).toHaveValue("glm-4.6");
  });

  it("keeps loaded configuration sections and drafts mounted when a background create-state refetch fails", async () => {
    const user = userEvent.setup();
    mockNodes();
    apiMocks.getNodeCreateStateMock.mockResolvedValue({
      node: agentNode(),
      capabilities: nodeCapabilities(),
    });

    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        { path: "/settings/agents/new", element: <AgentCreatePage /> },
        { path: "/settings/agents/:agentId", element: <div>Detail</div> },
      ],
      { initialEntries: ["/settings/agents/new"] },
    );
    render(withDataRouter(queryClient, router));

    const roleInput = await screen.findByLabelText(/Role agreement/i);
    await user.type(roleInput, "Keep my unsaved creation draft");
    expect(roleInput).toHaveValue("Keep my unsaved creation draft");

    apiMocks.getNodeCreateStateMock.mockRejectedValueOnce(new Error("GET create-state failed: 503"));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["settings", "nodes"] });
    });

    expect(await screen.findByRole("status")).toHaveTextContent(/503/);
    expect(screen.getByLabelText(/Role agreement/i)).toHaveValue("Keep my unsaved creation draft");
    expect(screen.getByRole("button", { name: /Create Agent/i })).toBeDisabled();
  });
});
