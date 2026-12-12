import { act, render, screen, within } from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { AgentsListPage } from "./agents-list-page";
import { AgentsRailDesktop } from "./agents-rail-desktop";

vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  { name: "settings list", View: AgentsListPage },
  { name: "desktop rail", View: AgentsRailDesktop },
])("$name follows agent health through contact refreshes", async ({ View }) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const agent = { kind: "agent", user_id: "user-1", agent_id: "planner", display_name: "Planner" };
  let snapshot: { status: string; health?: { state: string } } = { status: "online", health: { state: "degraded" } };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/im/v1/contacts?")) return Response.json({ items: [{ ...agent, ...snapshot }], next_cursor: null });
    if (url.endsWith("/im/v1/nodes")) return Response.json([]);
    return new Response(null, { status: 404 });
  });
  render(withMemoryRouter(createTestQueryClient(), <View />));
  const row = within(await screen.findByRole("button", { name: "Planner" }));
  expect(row.getByLabelText("degraded")).toBeVisible();

  // Healthy contacts omit the summary. Only the mounted view's own polling should refresh it.
  snapshot = { status: "online" };
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(await row.findByLabelText("online")).toBeVisible();

  snapshot = { status: "offline", health: { state: "degraded" } };
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(await row.findByLabelText("offline")).toBeVisible();
});
