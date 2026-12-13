import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../i18n";
import { AgentCreatePage } from "./agent-create-page";

const api = vi.hoisted(() => ({ listNodes: vi.fn(), getNodeCreateState: vi.fn(), createNodeAgent: vi.fn() }));
vi.mock("./im-agent-config-api", async importOriginal => ({
  ...await importOriginal<typeof import("./im-agent-config-api")>(),
  ...api,
}));
vi.mock("../../chat/contacts-api", async importOriginal => ({
  ...await importOriginal<typeof import("../../chat/contacts-api")>(),
  listContacts: async () => [],
}));

const makeClient = () => createTestQueryClient();
function renderCreate(client = makeClient()) {
  const router = createMemoryRouter([
    { path: "/settings/agents/new", element: <AgentCreatePage /> },
    { path: "/settings/nodes", element: <p>Device management</p> },
    { path: "/settings/agents", element: <p>Agent list</p> },
  ], { initialEntries: ["/settings/agents/new"] });
  render(withDataRouter(client, router));
}

afterEach(() => vi.resetAllMocks());

describe("Agent creation without a preselected device", () => {
  it("finishes loading after an empty device response and offers a way forward", async () => {
    let resolveNodes!: (nodes: []) => void;
    api.listNodes.mockReturnValue(new Promise<[]>(resolve => { resolveNodes = resolve; }));
    renderCreate();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await act(async () => resolveNodes([]));

    expect(await screen.findByRole("heading", { name: "Bind a device before creating an Agent" })).toBeVisible();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(api.getNodeCreateState).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Back to Agents" })).toHaveAttribute("href", "/settings/agents");
    await userEvent.click(screen.getByRole("link", { name: "Manage devices" }));
    expect(await screen.findByText("Device management")).toBeVisible();
  });

  it("blocks an empty computer and switches between ready subscription engines", async () => {
    const nodes = ["empty", "codex", "claude"].map(id => ({node_id:id, node_name:id, status:"online"}));
    api.listNodes.mockResolvedValue(nodes);
    api.getNodeCreateState.mockImplementation(async (id: string) => ({capabilities: {
      node_id:id, skills:[], tools:[], model_options:[], platform_default_model:"stale",
      worker_runtimes: id === "empty" ? [] : [{runtime:id, enabled:true, ready_for_main:true, models:[]}],
    }}));
    renderCreate();
    expect(await screen.findByText(/Main engine unavailable/)).toBeVisible();
    const submit = screen.getByRole("button", { name: /^Create agent$/i });
    expect(submit).toBeDisabled();
    for (const id of ["codex", "claude"]) {
      fireEvent.change(document.getElementById("owning-node")!, {target:{value:id}});
      await waitFor(() => expect(screen.getByTestId("main-runtime-select")).toHaveValue(id));
      expect(submit).toBeEnabled();
    }
  });

  it("rechecks a cached offline directory when entering creation after reconnect", async () => {
    const client = makeClient();
    const node = { node_id: "node-1", node_name: "Mini", status: "online" };
    client.setQueryData(["settings", "nodes"], [{...node, status: "offline"}]);
    api.listNodes.mockResolvedValue([node]);
    api.getNodeCreateState.mockResolvedValue({ capabilities: { ...node, skills: [], tools: [], model_options: [{name:"api",provider:"test"}], platform_default_model:"api" } });
    renderCreate(client);
    await waitFor(() => expect(screen.getByRole("button", { name: /^Create agent$/i })).toBeEnabled());
    expect(screen.getByRole("option", {name: "Mini (online)"})).toBeInTheDocument();
  });

  it("disables a previously ready form and keeps its draft when a catalog refresh fails", async () => {
    const client = makeClient();
    const node = { node_id: "node-1", node_name: "Mini", status: "online" };
    const catalog = { capabilities: { ...node, skills: [], tools: [], model_options: [{name:"api",provider:"test"}], platform_default_model:"api", features: [
      {key: "dreaming", label_i18n: "feature.dreaming.label", help_i18n: "feature.dreaming.help",
        default_on: true, available: true, requires: {features: [], tools: [], skills: []}},
    ] } };
    api.listNodes.mockResolvedValue([node]);
    api.getNodeCreateState.mockResolvedValueOnce(catalog).mockRejectedValueOnce(new Error("disconnected")).mockResolvedValue(catalog);
    renderCreate(client);
    await screen.findByLabelText(/^Default model/i);
    await userEvent.type(screen.getByLabelText(/^Agent ID/), "saved");
    const dreaming = () => screen.getByRole("checkbox", { name: /dreaming/i });
    expect(dreaming()).toBeChecked();
    await userEvent.click(dreaming());
    await act(async () => { await client.invalidateQueries({queryKey: ["settings", "nodes", node.node_id, "create-state"]}); });
    const retry = await screen.findByRole("button", {name: /Retry/i});
    expect(screen.getByRole("button", { name: /^Create agent$/i })).toBeDisabled();
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByRole("button", { name: /^Create agent$/i })).toBeEnabled());
    expect(screen.getByLabelText(/^Agent ID/)).toHaveValue("saved");
    expect(dreaming()).not.toBeChecked();
    // A node connection change clears the old catalog before its replacement arrives.
    let reconnect!: (value: typeof catalog) => void;
    api.getNodeCreateState.mockReturnValueOnce(new Promise(resolve => { reconnect = resolve; }));
    act(() => { void client.resetQueries({queryKey: ["settings", "nodes", node.node_id, "create-state"]}); });
    await waitFor(() => expect(screen.queryByRole("checkbox", {name: /dreaming/i})).toBeNull());
    await act(async () => reconnect(catalog));
    await screen.findByRole("checkbox", {name: /dreaming/i});
    expect(dreaming()).not.toBeChecked();
  });

  it("keeps the identity editable while the directory and selected catalog load", async () => {
    const node = { node_id: "node-1", node_name: "MacBook", status: "online" };
    const state = { capabilities: { ...node, skills: [], tools: [], model_options: [{name:"api",provider:"test"}], platform_default_model:"api" } };
    let finishDirectory!: (nodes: typeof node[]) => void;
    let finishCatalog!: (value: typeof state) => void;
    api.listNodes.mockReturnValue(new Promise(resolve => { finishDirectory = resolve; }));
    api.getNodeCreateState.mockReturnValue(new Promise(resolve => { finishCatalog = resolve; }));
    renderCreate();
    await userEvent.type(screen.getByLabelText(/^Agent ID/), "my_agent");
    await userEvent.type(screen.getByLabelText(/^Display Name/), "My agent");
    const submit = screen.getByRole("button", { name: /^Create agent$/i });
    expect(submit).toBeDisabled();
    await act(async () => finishDirectory([node]));
    await waitFor(() => expect(api.getNodeCreateState).toHaveBeenCalledWith("node-1"));
    expect(submit).toBeDisabled();
    fireEvent.submit(screen.getByTestId("agent-create"));
    expect(api.createNodeAgent).not.toHaveBeenCalled();

    await act(async () => finishCatalog(state));
    expect(await screen.findByLabelText(/^Default model/i)).toBeVisible();
    expect(screen.getByLabelText(/^Agent ID/)).toHaveValue("my_agent");
    expect(screen.getByLabelText(/^Display Name/)).toHaveValue("My agent");
    expect(submit).toBeEnabled();
  });
});
