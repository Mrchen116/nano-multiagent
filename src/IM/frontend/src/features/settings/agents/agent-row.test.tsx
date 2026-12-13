import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AgentRow, nodeLabelOf, statusOf } from "./agent-row";
import type { AgentSummary, NodeSummary } from "./im-agent-config-api";
import { agentNode } from "../../../test/agent-settings-fixtures";

const AGENT = {
  agent_id: "agent-1",
  owner_id: "owner-1",
  display_name: "Planner",
  description: "Coordinates milestones",
  profile_version: 1,
  default_model: null,
  workspace_root: null,
  workspace_is_default: null,
  node_id: "node-1",
  node_status: "online" as const,
  health: null
} satisfies AgentSummary;

const NODES: NodeSummary[] = [
  agentNode({ node_name: "mac-mini", last_heartbeat_at: "2026-08-18T00:00:00Z", agent_count: 1 })
];

function renderRow(overrides: Partial<Parameters<typeof AgentRow>[0]> = {}) {
  const onSelect = vi.fn();
  render(
    <AgentRow
      agent={AGENT}
      nodes={NODES}
      isActive={false}
      isMobile={false}
      onSelect={onSelect}
      {...overrides}
    />
  );
  return onSelect;
}

describe("nodeLabelOf", () => {
  it("prefers alias, then node_name, matching the Account page precedence", () => {
    const aliased = [{ ...NODES[0], alias: "工作室" }];
    expect(nodeLabelOf(AGENT, aliased)).toBe("工作室");
    expect(nodeLabelOf(AGENT, NODES)).toBe("mac-mini");
  });

  it("falls back to node_id when the nodes table lacks the node, and to null without an owning node", () => {
    expect(nodeLabelOf(AGENT, [])).toBe("node-1");
    expect(nodeLabelOf({ ...AGENT, node_id: null }, NODES)).toBeNull();
  });
});

describe("statusOf", () => {
  it("trusts the agent's node_status first and falls back to the nodes table", () => {
    expect(statusOf(AGENT, NODES)).toBe("online");
    expect(statusOf({ ...AGENT, node_status: null }, NODES)).toBe("online");
    expect(statusOf({ ...AGENT, node_status: null }, [])).toBe("offline");
    expect(statusOf({ ...AGENT, node_id: null, node_status: null }, NODES)).toBe("offline");
  });
});

describe("AgentRow on desktop", () => {
  it("shows display name, agent id, and the owning device label on the second line", () => {
    renderRow();

    const row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).getByText("Planner")).toBeInTheDocument();
    expect(within(row).getByText("agent-1")).toBeInTheDocument();
    expect(within(row).getByText("mac-mini")).toBeInTheDocument();
  });

  it("exposes presence only on the avatar badge — no standalone status dot on the second line", () => {
    renderRow();

    const row = screen.getByRole("button", { name: "Planner" });
    const badges = within(row).getAllByLabelText("online");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveClass("chat-avatar-status");
    expect(within(row).queryAllByLabelText("offline")).toHaveLength(0);
  });

  it("renders nothing at the trailing edge when the agent has no owning node", () => {
    renderRow({ agent: { ...AGENT, node_id: null, node_status: null } });

    const row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).queryByText("node-1")).not.toBeInTheDocument();
  });

  it("uses shared readable identity colors in normal and active states", () => {
    const { unmount } = render(
      <AgentRow agent={AGENT} nodes={NODES} isActive={false} isMobile={false} onSelect={() => {}} />
    );
    let row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).getByText("Planner")).toHaveClass("text-im-text");
    expect(within(row).getByText("agent-1")).toHaveClass("text-im-text-muted");
    expect(within(row).getByText("mac-mini")).toHaveClass("text-im-text-muted");
    unmount();

    render(
      <AgentRow agent={AGENT} nodes={NODES} isActive={true} isMobile={false} onSelect={() => {}} />
    );
    row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).getByText("Planner")).toHaveClass("text-im-text");
    expect(within(row).getByText("agent-1")).toHaveClass("text-im-text-muted");
    expect(within(row).getByText("mac-mini")).toHaveClass("text-im-text-muted");
  });

  it("gets its hover background from Tailwind classes, suppressed while active", () => {
    const { unmount } = render(
      <AgentRow agent={AGENT} nodes={NODES} isActive={false} isMobile={false} onSelect={() => {}} />
    );
    expect(screen.getByRole("button", { name: "Planner" })).toHaveClass(
      "hover:bg-[var(--im-hover)]",
      "focus-visible:bg-[var(--im-hover)]"
    );
    unmount();

    render(
      <AgentRow agent={AGENT} nodes={NODES} isActive={true} isMobile={false} onSelect={() => {}} />
    );
    expect(screen.getByRole("button", { name: "Planner" })).not.toHaveClass(
      "hover:bg-[var(--im-hover)]"
    );
  });

  it("keeps the full device name available when its secondary line is truncated", () => {
    renderRow();

    const row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).getByText("mac-mini")).toHaveAttribute("title", "mac-mini");
  });

  it("keeps the device label slot empty while the nodes query is pending", () => {
    renderRow({ nodes: [], nodesPending: true });

    const row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).queryByText("node-1")).not.toBeInTheDocument();
    expect(within(row).queryByText("mac-mini")).not.toBeInTheDocument();
  });

  it("marks the active row with the shared selection background and outline", () => {
    render(
      <AgentRow agent={AGENT} nodes={NODES} isActive={true} isMobile={false} onSelect={() => {}} />
    );

    const row = screen.getByRole("button", { name: "Planner" });
    expect(row).toHaveClass("outline", "outline-1");
    expect(row.style.background).toBe("var(--im-accent-soft)");
    expect(row.style.outlineColor).toBe("var(--im-accent-border)");
  });

  it("invokes onSelect with the agent id", async () => {
    const user = userEvent.setup();
    const onSelect = renderRow();

    await user.click(screen.getByRole("button", { name: "Planner" }));

    expect(onSelect).toHaveBeenCalledWith("agent-1");
  });
});

describe("AgentRow on mobile", () => {
  it("keeps the owner's device without repeating the owner's name", () => {
    renderRow({ isMobile: true });

    const row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).queryByText("Coordinates milestones")).toBeNull();
    expect(within(row).getByText("mac-mini")).toBeInTheDocument();
    expect(within(row).getByText("›")).toBeInTheDocument();
    expect(within(row).queryByText("agent-1")).not.toBeInTheDocument();
  });

  it("shows the manager and signature instead of device details on team rows", () => {
    renderRow({ isMobile: true, team: true, agent: { ...AGENT, description: "Lin", signature: "QA checks" } });
    const row = screen.getByRole("button", { name: "Planner" });
    expect(within(row).getByText("Lin")).toBeVisible();
    expect(within(row).getByText("QA checks")).toBeVisible();
    expect(within(row).queryByText("mac-mini")).toBeNull();
  });
});
