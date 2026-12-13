import { testAuthUser } from "../../../test/auth-user";
import { useAuthStore } from "../../auth/auth-store";
import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({ listContacts: vi.fn() }));
vi.mock("../../chat/contacts-api", () => apiMocks);

import { AgentsRailDesktop } from "./agents-rail-desktop";

const SAMPLE_AGENTS = [
  { agent_id: "agent-one", user_id: "user-one", owner_id: "owner-1", display_name: "Planner", kind: "agent", owner_display_name: "Planning", node_name: "Mini", status: "online", work_mode: "single_thread" },
  { agent_id: "agent-two", user_id: "user-two", owner_id: "owner-2", display_name: "Researcher", kind: "agent", owner_display_name: "Research", node_name: "Laptop", status: "offline", work_mode: "global" }
];

function renderRail(onSelectAgent = vi.fn()) {
  useAuthStore.setState({ user: testAuthUser("visitor", "visitor", "Visitor") });
  const queryClient = createTestQueryClient();
  return render(withMemoryRouter(queryClient, <AgentsRailDesktop activeId="agent-one" onSelectAgent={onSelectAgent} />));
}

afterEach(() => { apiMocks.listContacts.mockReset(); useAuthStore.getState().clear(); });

it("pairs public Agent manager names with their rows and selects the clicked Agent", async () => {
  apiMocks.listContacts.mockResolvedValue(SAMPLE_AGENTS);
  const onSelect = vi.fn();
  renderRail(onSelect);

  const planner = await screen.findByRole("button", { name: "Planner" });
  const researcher = screen.getByRole("button", { name: "Researcher" });
  expect(within(planner).getByText("Planning")).toBeVisible();
  expect(within(planner).queryByText("Laptop")).not.toBeInTheDocument();
  expect(within(researcher).getByText("Research")).toBeVisible();
  expect(planner).toHaveAttribute("aria-current", "page");
  expect(researcher).not.toHaveAttribute("aria-current");
  await userEvent.click(researcher);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("agent-two");
});

it("remains a desktop-only rail", async () => {
  apiMocks.listContacts.mockResolvedValue([]);
  renderRail();
  expect(await screen.findByTestId("agents-rail-desktop")).toHaveClass("hidden", "lg:flex");
});
