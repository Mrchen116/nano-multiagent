import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { testAuthUser } from "../../../test/auth-user";
import { useAuthStore } from "../../auth/auth-store";
import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { AGENTS_RAIL_WIDTH_STORAGE_KEY } from "../../../hooks/use-resizable-pane-width";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({ listContacts: vi.fn(), getPersonalAgent: vi.fn() }));
vi.mock("../../chat/contacts-api", () => ({ listContacts: apiMocks.listContacts }));
vi.mock("../../personal-agent/personal-agent-api", () => ({ getPersonalAgent: apiMocks.getPersonalAgent }));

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

beforeEach(() => {
  window.localStorage.clear();
  apiMocks.getPersonalAgent.mockResolvedValue({ binding: null, policy: null, creation: null });
});
afterEach(() => {
  cleanup();
  apiMocks.listContacts.mockReset();
  apiMocks.getPersonalAgent.mockReset();
  useAuthStore.getState().clear();
  window.localStorage.clear();
});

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

it("remains a desktop-only rail and defaults to 280px with a draggable splitter", async () => {
  apiMocks.listContacts.mockResolvedValue([]);
  const first = renderRail();
  const rail = await screen.findByTestId("agents-rail-desktop");
  const splitter = screen.getByTestId("agents-rail-splitter");

  expect(rail).toHaveClass("hidden", "lg:flex");
  expect(rail).toHaveStyle({ width: "280px", flexBasis: "280px" });
  expect(splitter).toHaveClass("ws-splitter", "hidden", "lg:block");

  fireEvent.pointerDown(splitter, { button: 0, clientX: 280 });
  fireEvent.pointerMove(window, { clientX: 345 });
  fireEvent.pointerUp(window);
  expect(rail).toHaveStyle({ width: "345px", flexBasis: "345px" });
  expect(window.localStorage.getItem(AGENTS_RAIL_WIDTH_STORAGE_KEY)).toBe("345");

  // Remounting preserves persisted width immediately.
  first.unmount();
  renderRail();
  const remountedRail = await screen.findByTestId("agents-rail-desktop");
  const remountedSplitter = screen.getByTestId("agents-rail-splitter");
  expect(remountedRail).toHaveStyle({ width: "345px", flexBasis: "345px" });

  // Double-click resets back to 280px.
  fireEvent.doubleClick(remountedSplitter);
  expect(remountedRail).toHaveStyle({ width: "280px", flexBasis: "280px" });
  expect(window.localStorage.getItem(AGENTS_RAIL_WIDTH_STORAGE_KEY)).toBe("280");
});

it("keeps .im-settings-action and PA create CTA self-contained inside the desktop rail without .im-agent-settings", async () => {
  apiMocks.listContacts.mockResolvedValue([]);
  apiMocks.getPersonalAgent.mockResolvedValue({ binding: null, policy: null, creation: null });

  const cssText = readFileSync(resolve(__dirname, "agent-settings.css"), "utf8");
  const styleEl = document.createElement("style");
  styleEl.textContent = cssText;
  document.head.appendChild(styleEl);

  try {
    renderRail();
    const rail = await screen.findByTestId("agents-rail-desktop");
    const createBtn = await within(rail).findByRole("button", { name: "Create personal assistant" });

    // The rail is a sibling of .im-agent-settings rather than a descendant.
    expect(createBtn.closest(".im-agent-settings")).toBeNull();
    expect(createBtn.closest(".im-agent-settings-rail")).toBe(rail);
    expect(createBtn).toHaveClass("im-settings-action", "agents-pa-create-btn");

    const computed = window.getComputedStyle(createBtn);
    expect(computed.display).toBe("inline-flex");
    expect(computed.padding).toBe("5px 11px");
    expect(computed.minHeight).toBe("32px");
    expect(computed.fontSize).toBe("13px");
    expect(computed.lineHeight).toBe("20px");
    expect(computed.borderRadius).toBe("6px");

    // Guard against re-introducing ancestor-scoped .im-settings-action geometry or unguarded row outline resets.
    expect(cssText).not.toMatch(/\.im-agent-settings\s+:is\(\.im-btn,\s*\.im-settings-action\)/);
    expect(cssText).toMatch(/\.im-settings-action:focus-visible\s*\{[^}]*outline:/);
    expect(cssText).toMatch(/\.im-agent-settings-rail\s+\.agents-pa-section:not\(\.agents-pa-create-card\)\s*>\s*button/);
    expect(cssText).toMatch(/\.im-settings-action\.im-settings-action-primary\s*\{/);
  } finally {
    styleEl.remove();
  }
});
