import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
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

const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function renderCreate(client = makeClient()) {
  const router = createMemoryRouter([
    { path: "/settings/agents/new", element: <AgentCreatePage /> },
    { path: "/settings/nodes", element: <p>Device management</p> },
    { path: "/settings/agents", element: <p>Agent list</p> },
  ], { initialEntries: ["/settings/agents/new"] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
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

  it("rechecks a cached offline directory when entering creation after reconnect", async () => {
    const client = makeClient();
    const node = { node_id: "node-1", node_name: "Mini", status: "online" };
    client.setQueryData(["settings", "nodes"], [{...node, status: "offline"}]);
    api.listNodes.mockResolvedValue([node]);
    api.getNodeCreateState.mockResolvedValue({ capabilities: { ...node, skills: [], tools: [], model_options: [] } });
    renderCreate(client);
    await waitFor(() => expect(screen.getByRole("button", { name: /^Create agent$/i })).toBeEnabled());
    expect(screen.getByRole("option", {name: "Mini (online)"})).toBeInTheDocument();
  });

  it("disables a previously ready form and keeps its draft when a catalog refresh fails", async () => {
    const client = makeClient();
    const node = { node_id: "node-1", node_name: "Mini", status: "online" };
    const catalog = { capabilities: { ...node, skills: [], tools: [], model_options: [], features: [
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
    const state = { capabilities: { ...node, skills: [], tools: [], model_options: [] } };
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
