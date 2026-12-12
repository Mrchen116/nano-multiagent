import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { testAuthUser } from "../../test/auth-user";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import type { UserStreamSubscriber } from "../../realtime/user-stream/user-stream-runtime";
import { useMembershipCache } from "../chat/use-membership-cache";
import { PeopleDirectoryPage } from "./people-directory-page";

let stream: UserStreamSubscriber;
vi.mock("../../realtime/user-stream", () => ({
  subscribeUserStream(subscriber: UserStreamSubscriber) {
    stream = subscriber;
    return () => {};
  },
}));

function LivePeople() {
  useMembershipCache();
  return <PeopleDirectoryPage />;
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function renderPeoplePage() {
  const client = createTestQueryClient();
  return render(
    withMemoryRouter(
      client,
      <Routes>
        <Route path="/people" element={<LivePeople />} />
        <Route path="/chat/:conversationId" element={<div>Opened DM</div>} />
        <Route path="/settings/agents/:agentId" element={<div>Opened Agent Profile</div>} />
        <Route path="/settings/company" element={<div>Company Admin</div>} />
        <Route path="/settings/account" element={<div>Account Settings</div>} />
      </Routes>,
      { initialEntries: ["/people"] },
    )
  );
}

describe("PeopleDirectoryPage", () => {
  beforeEach(async () => {
    await act(async () => setLanguage("en"));
    useAuthStore.getState().setSession({
      access_token: "token",
      user: testAuthUser("u-self", "alex", "Alex Chen", { owner_id: "o-self" })
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
  });

  it("lists colleagues with @username, public PA chat, specialist Agent profile links, and self badge", async () => {
    const user = userEvent.setup();
    const postBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/im/v1/people")) {
          const q = new URL(url, "http://im.test").searchParams.get("q");
          const self = {
            person: {user_id:"u-self", kind:"human", display_name:"Alex Chen", username:"alex"},
            agents: [],
          };
          const lin = {
            person: {user_id:"u-lin", kind:"human", display_name:"Lin Xia", username:"linxia"},
            agents: [
              {
                user_id: "pa-lin",
                kind: "agent",
                role: "personal",
                agent_id: "lin-pa",
                owner_id: "o-lin",
                owner_user_id: "u-lin",
                display_name: "Lin Assistant",
                status: "online",
              },
              {
                user_id: "ag-qa",
                kind: "agent",
                agent_id: "qa-bot",
                owner_id: "o-lin",
                owner_user_id: "u-lin",
                display_name: "QA Inspector",
                status: "online",
              },
            ],
          };
          return jsonResponse({items:q ? [lin] : [self, lin], next_cursor:null});
        }
        if (url.endsWith("/im/v1/conversations") && init?.method === "POST") {
          postBodies.push(JSON.parse(String(init.body)));
          return jsonResponse({
            id:"dm-1",title:"Lin Assistant",type:"direct",direct_kind:"user-agent",participants:[],participant_ids:[],
            owner_id:"u-self",creator_id:"u-self",created_at:"2026-01-01",is_pinned:false,is_muted:false,unread_count:0,
            last_message_preview:null,last_message_at:null,
          });
        }
        return new Response(null, { status: 404 });
      })
    );

    renderPeoplePage();
    expect(await screen.findByText("2 members")).toBeVisible();
    expect(screen.getByRole("link", { name: "Manage members" })).toHaveAttribute("href", "/settings/company");

    const selfRow = screen.getByTestId("person-row-u-self");
    expect(within(selfRow).getByText("You")).toBeVisible();
    expect(within(selfRow).getByRole("link", { name: "Your profile" })).toHaveAttribute("href", "/settings/account");
    expect(within(selfRow).queryByRole("button", { name: "Message" })).toBeNull();

    const linRow = screen.getByTestId("person-row-u-lin");
    expect(within(linRow).getByText("@linxia")).toBeVisible();
    expect(within(linRow).getByRole("link", { name: /QA Inspector/ })).toHaveAttribute("href", "/settings/agents/qa-bot");

    await user.type(screen.getByRole("searchbox"), "@linxia");
    expect(screen.queryByTestId("person-row-u-self")).toBeNull();
    expect(await screen.findByTestId("person-row-u-lin")).toBeVisible();

    await user.click(within(screen.getByTestId("person-row-u-lin")).getByRole("button", { name: /Lin Assistant/ }));
    expect(await screen.findByText("Opened DM")).toBeVisible();
    expect(postBodies).toEqual([
      {
        type: "direct",
        title: "Lin Assistant",
        participants: [{ type: "user", id: "u-self" }, { type: "agent", id: "lin-pa" }]
      }
    ]);
  });

  it("applies live presence to a late second page and search without fetching again", async () => {
    const user = userEvent.setup();
    const person = {user_id:"lin", kind:"human", display_name:"Lin", username:"lin"};
    const agent = {kind:"agent", user_id:"planner-user", agent_id:"planner", display_name:"Planner", status:"online"};
    const result = {items:[{person, agents:[agent]}], next_cursor:null};
    let finish!: (response: Response) => void;
    const read = vi.fn(async (input: RequestInfo | URL) => {
      const params = new URL(String(input), "http://im.test").searchParams;
      if (params.has("cursor")) return new Promise<Response>(resolve => { finish = resolve; });
      if (params.get("q")) return jsonResponse(result);
      return jsonResponse({
        items:[{person:{...person, user_id:"first", display_name:"First"}, agents:[]}],
        next_cursor:"first",
      });
    });
    vi.stubGlobal("fetch", read);
    const presence = (patch: Record<string, unknown>) => act(() => stream.onEvent({
      eventType:"agent.status_changed", payload:{agent_id:"planner", ...patch},
    }));
    renderPeoplePage();
    await user.click(await screen.findByRole("button", {name:"Load more"}));
    expect(finish).toBeDefined();
    presence({status:"online", health:{state:"degraded"}});
    await act(async () => finish(jsonResponse(result)));
    await screen.findByRole("link", {name:/Planner/});
    const chip = () => within(screen.getByRole("link", {name:/Planner/}));
    expect(await chip().findByLabelText("degraded")).toBeVisible();
    presence({status:"offline"});
    expect(await chip().findByLabelText("offline")).toBeVisible();
    presence({status:"online"});
    expect(await chip().findByLabelText("degraded")).toBeVisible();
    presence({status:"online", health:null});
    expect(await chip().findByLabelText("online")).toBeVisible();
    expect(screen.getByTestId("person-row-first")).toBeVisible();
    await user.type(screen.getByRole("searchbox"), "P");
    expect(await screen.findByText("Planner")).toBeVisible();
    presence({status:"online", health:{state:"degraded"}});
    expect(await chip().findByLabelText("degraded")).toBeVisible();
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("requests the next page only on demand, and searches the entire directory with a fresh cursor", async () => {
    const user = userEvent.setup();
    const paths: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://im.test");
      paths.push(path);
      const search = path.searchParams.get("q") || "";
      const cursor = path.searchParams.get("cursor");
      const id = search ? "found" : cursor ? "second" : "first";
      return jsonResponse({
        items:[{person:{user_id:id,kind:"human",display_name:id,username:id},agents:[]}],
        next_cursor:!search && !cursor ? "after-first" : null,
      });
    }));

    renderPeoplePage();
    const first = await screen.findByTestId("person-row-first");
    expect(within(first).getByRole("button", {name:"Message"})).toBeEnabled();
    expect(paths).toHaveLength(1);
    expect(await screen.findByText("1 shown")).toBeVisible();
    await user.click(screen.getByRole("button",{name:"Load more"}));
    expect(await screen.findByTestId("person-row-second")).toBeVisible();
    expect(paths[1]?.searchParams.get("cursor")).toBe("after-first");
    await user.type(screen.getByRole("searchbox"), "remote");
    expect(await screen.findByTestId("person-row-found")).toBeVisible();
    expect(screen.queryByTestId("person-row-second")).toBeNull();
    expect(paths.at(-1)?.searchParams.get("q")).toBe("remote");
    expect(paths.at(-1)?.searchParams.has("cursor")).toBe(false);
  });

  it("shows a retryable error state instead of masquerading as empty when contacts fail to load", async () => {
    const user = userEvent.setup();
    let failed = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (failed) return new Response("boom", { status: 503 });
        return jsonResponse({
          items: [{person:{ user_id: "u-self", kind: "human", display_name: "Alex Chen", username: "alex" }, agents:[]}],
          next_cursor: null
        });
      })
    );

    renderPeoplePage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load teammates right now.");
    expect(screen.queryByTestId("people-membership-guide")).toBeNull();
    failed = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("1 members")).toBeVisible();
  });

  it("shows membership guidance without loading people for a pending account", async () => {
    useAuthStore.getState().setSession({
      access_token: "token",
      user: testAuthUser("u-solo", "solo", "Solo User", {
        owner_id: "o-solo",
        membership_status: "pending",
        team_role: "member" as const, is_company_admin: false,
      })
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          items: [{ user_id: "u-solo", kind: "human", display_name: "Solo User", username: "solo" }],
          next_cursor: null
        })
      )
    );

    renderPeoplePage();
    const guide = await screen.findByTestId("people-membership-guide");
    expect(within(guide).getByText("Waiting for team approval")).toBeVisible();
    expect(within(guide).getByRole("link", { name: "View team membership" })).toHaveAttribute("href", "/membership");
    expect(screen.queryByTestId("person-row-u-solo")).toBeNull();
    expect(screen.queryByText(/Public PA/i)).toBeNull();
    expect(screen.queryByText(/No matching teammates/i)).toBeNull();
  });
});
