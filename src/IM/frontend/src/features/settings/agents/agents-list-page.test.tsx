import {lifecycleFixture} from "../../../test/lifecycle-fixture";
import userEvent from "@testing-library/user-event";
import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => apiMocks.navigate };
});

import { appRoutes } from "../../../app/router";
import { renderRouter } from "../../../test/render-router";
import { agentNode } from "../../../test/agent-settings-fixtures";

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

const SAMPLE_AGENTS = [
  {
    agent_id: "agent-core-1",
    owner_id: "user-1",
    display_name: "Core Planner",
    description: "Milestone execution coordinator",
    profile_version: 12,
    default_model: "codex_oauth:gpt-5.5",
    workspace_root: "/workspace/agent-core-1",
    workspace_is_default: true,
    node_id: "node-app-01",
    node_status: "online",
    updated_at: "2026-03-13T10:00:00Z"
  }
];

const SAMPLE_NODES = [
  agentNode({ node_id: "node-app-01", agent_count: 1 })
];

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function mockAgentsAndNodes(agents: unknown = SAMPLE_AGENTS, nodes: unknown = SAMPLE_NODES) {
  fetchMock.mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/im/v1/contacts?")) return jsonResponse({items: (agents as typeof SAMPLE_AGENTS).map(a => ({ user_id: a.agent_id, kind: "agent", agent_id: a.agent_id, owner_id: a.owner_id, display_name: a.display_name, owner_display_name: "Owner", node_name: "MacBook", status: a.node_status, work_mode: "single_thread" })), next_cursor: null});
    if (url.split("?")[0].endsWith("/im/v1/nodes")) return jsonResponse(nodes);
    return new Response(null, { status: 404 });
  });
}

afterEach(() => {
  fetchMock.mockReset();
  apiMocks.navigate.mockReset();
});

describe("agents list page", () => {
  it("lists agents and opens the selected agent overview", async () => {
    const user = userEvent.setup();
    mockAgentsAndNodes();

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });

    await user.click(await screen.findByRole("button", { name: /Core Planner/i }));

    expect(apiMocks.navigate).toHaveBeenCalledWith("/settings/agents/agent-core-1?view=overview");
  });

  it("hides repeated device names on a single device and shows them when multiple devices exist", async () => {
    mockAgentsAndNodes();

    const first = renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });

    const singleRow = await screen.findByRole("button", { name: /Core Planner/i });
    expect(singleRow).not.toHaveTextContent("MacBook");
    first.unmount();

    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/im/v1/contacts?")) {
        return jsonResponse({
          items: [
            { user_id: "a1", kind: "agent", agent_id: "agent-1", owner_id: "user-1", display_name: "Core Planner", owner_display_name: "Owner", node_name: "MacBook", status: "online", work_mode: "global" },
            { user_id: "a2", kind: "agent", agent_id: "agent-2", owner_id: "user-1", display_name: "Night Runner", owner_display_name: "Owner", node_name: "Mac Mini", status: "online", work_mode: "global" },
          ],
          next_cursor: null,
        });
      }
      if (url.split("?")[0].endsWith("/im/v1/nodes")) return jsonResponse(SAMPLE_NODES);
      return new Response(null, { status: 404 });
    });

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    const multiRow1 = await screen.findByRole("button", { name: /Core Planner/i });
    const multiRow2 = await screen.findByRole("button", { name: /Night Runner/i });
    expect(multiRow1).toHaveTextContent("MacBook");
    expect(multiRow2).toHaveTextContent("Mac Mini");
  });

  it("identifies an agent search with no matches and restores rows when cleared", async () => {
    const user = userEvent.setup();
    mockAgentsAndNodes();
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    await screen.findByRole("button", { name: /Core Planner/i });
    await user.type(screen.getByRole("searchbox"), "absent-agent");
    expect(screen.getByText("No matching agents")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Core Planner/i })).not.toBeInTheDocument();
    await user.clear(screen.getByRole("searchbox"));
    expect(screen.getByRole("button", { name: /Core Planner/i })).toBeInTheDocument();
  });

  it("shows an empty state with a path to nodes", async () => {
    mockAgentsAndNodes([], []);

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });

    expect(await screen.findByText(/No agents yet/i)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Open Nodes/i })[0]).toHaveAttribute(
      "href",
      "/settings/nodes"
    );
  });

  it("shows the load error and retries the agent list", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.split("?")[0].endsWith("/im/v1/nodes")) return jsonResponse(SAMPLE_NODES);
      if (url.includes("/im/v1/contacts?")) {
        if (new URL(url, "http://im.test").searchParams.get("kind") !== "agent") {
          return jsonResponse({items: [], next_cursor: null});
        }
        attempts += 1;
        return attempts === 1
          ? jsonResponse({ detail: "upstream unavailable" }, 503)
          : jsonResponse({items: SAMPLE_AGENTS.map(a => ({...a, user_id:a.agent_id, kind:"agent", status:a.node_status})),next_cursor:null});
      }
      return new Response(null, { status: 404 });
    });

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });

    expect(await screen.findByText(/upstream unavailable/i)).toBeInTheDocument();
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: /Retry/i }));

    expect(await screen.findByText("Core Planner")).toBeInTheDocument();
  });
  it("keeps the bound personal assistant separate from other agents and opens its overview", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith("/im/v1/personal-agent")) return jsonResponse({policy:null,binding: {binding_id:"b-active", owner_id:"user-1",node_id:"node-1",node_epoch:1,conversation_id:"chat-pa",agent_id:"my-pa", display_name:"My assistant", owner_user_id:"user-1", status:"active"}, creation:null});
      if (url.includes("/im/v1/contacts?")) return jsonResponse({items:[
        {user_id:"owned",kind:"agent",agent_id:"writer",display_name:"Writer",owner_id:"legacy-manager",owner_user_id:"user-1"},
        {user_id:"team",kind:"agent",agent_id:"review",display_name:"Inspector",owner_user_id:"other-user",signature:"Checks releases"},
        {user_id:"other",kind:"agent",agent_id:"other-pa",display_name:"Someone else's assistant",owner_id:"other-user",role:"personal"},
        {user_id:"mine",kind:"agent",agent_id:"my-pa",display_name:"My assistant",owner_id:"user-1",owner_display_name:"Owner only search",role:"personal"}
      ],next_cursor:null});
      return new Response(null,{status:404});
    });
    renderRouter({routes:appRoutes,initialEntries:["/settings/agents"]});
    const own = await screen.findByRole("button",{name:"My assistant"});
    expect(screen.getAllByText("My assistant")).toHaveLength(1);
    const personal = screen.getByRole("region",{name:"My personal assistant"});
    expect(within(personal).getAllByRole("button")).toEqual([own]);
    expect(within(screen.getByRole("region",{name:"Agents I manage"})).getByRole("button",{name:"Writer"})).toBeVisible();
    expect(screen.queryByText("Inspector")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Team" }));
    expect(screen.getByText("Inspector")).toBeVisible();
    expect(screen.queryByText("Someone else's assistant")).toBeNull();
    expect(screen.queryByText("Writer")).toBeNull();
    const search = screen.getByRole("searchbox");
    await user.type(search, "releases");
    expect(screen.getByText("Inspector")).toBeVisible();
    await user.clear(search);
    expect(screen.getByRole("button", { name: "Team" })).toHaveAttribute("aria-pressed", "true");
    await user.type(search, "Someone else");
    expect(screen.getByText("Someone else's assistant")).toBeVisible();
    await user.clear(search);
    await user.type(screen.getByRole("searchbox"), "Owner only search");
    expect(screen.getByRole("button", {name:"My assistant"})).toBeInTheDocument();
    expect(screen.queryByText("Agents I manage")).toBeNull();
    expect(screen.queryByText("Other members’ agents")).toBeNull();
    await user.click(screen.getByRole("button", {name:"My assistant"}));
    expect(apiMocks.navigate).toHaveBeenCalledWith("/settings/agents/my-pa?view=overview");
  });

  it("renders the contact badge and reads individual status only for a legacy contact", async () => {
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.includes("/im/v1/contacts?")) return jsonResponse({items:[
        {user_id:"u1",kind:"agent",owner_id:"user-1",agent_id:"current",display_name:"Current",lifecycle_disabled:true},
        {user_id:"u2",kind:"agent",owner_id:"user-1",agent_id:"enabled",display_name:"Enabled",lifecycle_disabled:false},
        {user_id:"u3",kind:"agent",owner_id:"user-1",agent_id:"legacy",display_name:"Legacy"}
      ],next_cursor:null});
      if (url.endsWith("/legacy/lifecycle")) return jsonResponse(lifecycleFixture("legacy",{desired:"disabled",observed:"disabled",revision:2,applied_revision:2}));
      return new Response(null,{status:404});
    });
    renderRouter({routes:appRoutes,initialEntries:["/settings/agents"]});
    for (const name of ["Current", "Legacy"]) {
      const row = await screen.findByRole("button",{name});
      expect(await within(row).findByText("Disabled")).toBeVisible();
    }
    expect(within(screen.getByRole("button",{name:"Enabled"})).queryByText("Disabled")).toBeNull();
    const lifecycleReads = fetchMock.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith("/lifecycle"));
    expect(lifecycleReads).toEqual(["/im/v1/agents/legacy/lifecycle"]);
  });

  it("keeps public agents usable when the personal assistant lookup fails", async () => {
    mockAgentsAndNodes();
    renderRouter({routes:appRoutes,initialEntries:["/settings/agents"]});
    expect(await screen.findByRole("button",{name:/Core Planner/})).toBeInTheDocument();
    expect(await screen.findByText(/Personal assistant unavailable/)).toBeInTheDocument();
  });

  it("offers a setup continuation link when personal assistant creation is still pending", async () => {
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith("/im/v1/personal-agent")) {
        return jsonResponse({
          policy:null, binding: { binding_id:"b-pending", owner_id:"user-1", node_id:"node-1",node_epoch:1,conversation_id:"chat-pa",agent_id: "pa-pending", display_name: "Kugou", owner_user_id: "user-1", status: "pending" },
          creation: { request_key: "rk-pending" },
        });
      }
      if (url.includes("/im/v1/contacts?")) return jsonResponse({ items: [{kind:"agent",agent_id:"pa-pending",user_id:"pa-user",display_name:"Kugou"}], next_cursor: null });
      return new Response(null, { status: 404 });
    });
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    expect(await screen.findByText("Assistant setup in progress")).toBeVisible();
    expect(screen.getByRole("link", { name: "Continue assistant setup" })).toHaveAttribute("href", "/onboarding");
    expect(screen.queryByRole("button", { name: /Kugou/ })).not.toBeInTheDocument();
  });

});
