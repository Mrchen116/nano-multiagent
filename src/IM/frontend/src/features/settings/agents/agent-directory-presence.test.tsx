import { act, render, screen, within } from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import type { UserStreamEvent, UserStreamSubscriber } from "../../../realtime/user-stream/user-stream-runtime";
import { testAuthUser } from "../../../test/auth-user";
import { useAuthStore } from "../../auth/auth-store";
import { useMembershipCache } from "../../chat/use-membership-cache";
import { AgentsListPage } from "./agents-list-page";
import { AgentsRailDesktop } from "./agents-rail-desktop";

const subscribers = new Set<UserStreamSubscriber>();
vi.mock("../../../realtime/user-stream", () => ({
  subscribeUserStream(subscriber: UserStreamSubscriber) {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  },
}));

function emit(event: UserStreamEvent) {
  act(() => { for (const subscriber of subscribers) subscriber.onEvent(event); });
}

afterEach(() => {
  useAuthStore.getState().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  { name: "settings list", View: AgentsListPage },
  { name: "desktop rail", View: AgentsRailDesktop },
])("$name follows live agent health without polling contacts", async ({ View }) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  useAuthStore.getState().setSession({access_token: "token", user: testAuthUser("owner", "owner", "Owner")});
  const agent = { kind: "agent", user_id: "user-1", agent_id: "planner", display_name: "Planner", status: "online" } as const;
  const degraded = { state: "degraded" };
  const readContacts = vi.fn(() => Response.json({ items: [{ ...agent, health: degraded }], next_cursor: null }));
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/im/v1/contacts?")) return readContacts();
    if (url.endsWith("/im/v1/nodes")) return Response.json([]);
    return new Response(null, { status: 404 });
  });
  function Directory() {
    useMembershipCache();
    return <View />;
  }
  render(withMemoryRouter(createTestQueryClient(), <Directory />));
  const row = within(await screen.findByRole("button", { name: "Planner" }));
  expect(row.getByLabelText("degraded")).toBeVisible();

  // Missing health retains the previous value in a patch, but clears it in a complete snapshot.
  const presence = (patch: Record<string, unknown>) => emit({
    eventType: "agent.status_changed", payload: { agent_id: agent.agent_id, ...patch },
  });
  presence({status: "offline"});
  expect(await row.findByLabelText("offline")).toBeVisible();
  presence({status: "online"});
  expect(await row.findByLabelText("degraded")).toBeVisible();
  emit({eventType: "contacts.changed", payload: {}, contactDelta: { upserts: [agent], removed_user_ids: [] }});
  expect(await row.findByLabelText("online")).toBeVisible();

  presence({status: "online", health: degraded});
  expect(await row.findByLabelText("degraded")).toBeVisible();
  presence({status: "online", health: null});
  expect(await row.findByLabelText("online")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(readContacts).toHaveBeenCalledTimes(1);
});
